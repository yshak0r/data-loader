package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"dc-loader-wails/backend/csv"
	"dc-loader-wails/backend/database"
	"dc-loader-wails/backend/license"
	"dc-loader-wails/backend/models"
	"dc-loader-wails/backend/rossconnect"
	"dc-loader-wails/backend/scripts"
	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// App struct manages application state and exposes methods to Wails frontend.
type App struct {
	ctx         context.Context
	dbManager   *database.Manager
	scriptsMgr  *scripts.Manager
	execMu      sync.Mutex
	runningExec map[string]bool

	// background promotion jobs started by this process: job id -> state
	jobsMu   sync.Mutex
	jobCalls map[string]*promoJobCall

	dcInvWsMu     sync.Mutex
	dcInvWsCancel context.CancelFunc
}

// NewApp creates a new App application struct.
func NewApp() *App {
	// Pre-warm machine fingerprint so startup licensing check resolves in < 1ms
	go func() {
		_ = license.GetMachineFingerprint()
	}()

	return &App{
		dbManager:   database.NewManager(),
		scriptsMgr:  scripts.NewManager(),
		runningExec: make(map[string]bool),
		jobCalls:    make(map[string]*promoJobCall),
	}
}

// startup is called when the app starts. The context is saved so we can call the runtime methods.
func (a *App) startup(ctx context.Context) {
	a.ctx = ctx
}

// Window Management
func (a *App) MinimizeWindow() {
	runtime.WindowMinimise(a.ctx)
}

func (a *App) ToggleMaximizeWindow() {
	runtime.WindowToggleMaximise(a.ctx)
}

func (a *App) CloseWindow() {
	runtime.Quit(a.ctx)
}

// Database Connection & Profile Bridge
func (a *App) ConnectDatabase(cfg models.DatabaseConfig) models.ConnectionResult {
	ok, msg, latency := a.dbManager.Connect(a.ctx, cfg)
	if ok {
		for _, dom := range []string{"inventory", "sales_orders"} {
			script := a.scriptsMgr.GetScriptContent(dom, scripts.SlotCreateTable)
			_, _ = a.dbManager.EnsureTableExistsWithScript(a.ctx, dom, script)
		}
	}
	return models.ConnectionResult{
		Success:   ok,
		Message:   msg,
		LatencyMs: latency,
	}
}

func (a *App) TestDatabaseConnection(cfg models.DatabaseConfig) models.ConnectionResult {
	ok, msg, latency := a.dbManager.TestConnection(a.ctx, cfg)
	return models.ConnectionResult{
		Success:   ok,
		Message:   msg,
		LatencyMs: latency,
	}
}

func (a *App) GetDatabaseStatus() models.ConnectionStatus {
	return a.dbManager.GetStatus()
}

func (a *App) DisconnectDatabase() bool {
	a.dbManager.Disconnect()
	return true
}

func (a *App) DropStagingTable(domain string) models.TableResult {
	script := a.scriptsMgr.GetScriptContent(domain, scripts.SlotCreateTable)
	ok, msg := a.dbManager.DropStagingTablesWithScript(a.ctx, domain, script)
	if ok {
		runtime.EventsEmit(a.ctx, "dcload:countsUpdated", map[string]string{"domain": domain, "op": "drop_table"})
	}
	return models.TableResult{
		Success: ok,
		Message: msg,
	}
}

func (a *App) EnsureTableExistsWithOptions(domain string, dropFirst bool) models.TableResult {
	script := a.scriptsMgr.GetScriptContent(domain, scripts.SlotCreateTable)
	if dropFirst {
		if ok, msg := a.dbManager.DropStagingTablesWithScript(a.ctx, domain, script); !ok {
			return models.TableResult{
				Success: false,
				Message: fmt.Sprintf("Failed to drop existing table before create: %s", msg),
			}
		}
	}
	ok, msg := a.dbManager.EnsureTableExistsWithScript(a.ctx, domain, script)
	if ok {
		runtime.EventsEmit(a.ctx, "dcload:countsUpdated", map[string]string{"domain": domain, "op": "create_table"})
	}
	return models.TableResult{
		Success: ok,
		Message: msg,
	}
}

func (a *App) EnsureTableExists(domain string) models.TableResult {
	return a.EnsureTableExistsWithOptions(domain, false)
}

func (a *App) ClearStagedData(domain string) models.ClearResult {
	ok, count, msg := a.dbManager.ClearStagedData(a.ctx, domain)
	return models.ClearResult{
		Success:     ok,
		DeletedRows: count,
		Message:     msg,
	}
}

func (a *App) ListStagingTables() ([]models.StagingTableInfo, error) {
	return a.dbManager.ListStagingTables(a.ctx)
}

func (a *App) ExecuteCustomDDL(script string) models.TableResult {
	ok, msg := a.dbManager.ExecuteCustomDDL(a.ctx, script)
	if ok {
		runtime.EventsEmit(a.ctx, "dcload:countsUpdated", map[string]string{"op": "custom_ddl"})
	}
	return models.TableResult{
		Success: ok,
		Message: msg,
	}
}

func (a *App) DropCustomTable(targetTable string) models.TableResult {
	ok, msg := a.dbManager.DropTable(a.ctx, targetTable)
	if ok {
		runtime.EventsEmit(a.ctx, "dcload:countsUpdated", map[string]string{"op": "drop_table", "table": targetTable})
	}
	return models.TableResult{
		Success: ok,
		Message: msg,
	}
}

// CSV Ingestion & Execution Engine
func (a *App) UploadCsv(filePath string, companyCode string, division string, domain string) models.UploadResult {
	// Defensive swap if caller inverted division and domain
	if (division == "inventory" || division == "sales_orders" || division == "so") && (domain != "inventory" && domain != "sales_orders" && domain != "so") {
		division, domain = domain, division
	}
	if division == "" {
		division = "1"
	}

	db, _, err := a.dbManager.GetDB()
	if err != nil {
		return models.UploadResult{
			Success: false,
			Message: err.Error(),
			Domain:  domain,
		}
	}

	// Automatically ensure the target staging table and schema exist before streaming
	tableScript := a.scriptsMgr.GetScriptContent(domain, scripts.SlotCreateTable)
	if ok, errMsg := a.dbManager.EnsureTableExistsWithScript(a.ctx, domain, tableScript); !ok {
		return models.UploadResult{
			Success: false,
			Message: fmt.Sprintf("Failed to prepare staging table: %s", errMsg),
			Domain:  domain,
		}
	}

	progressCb := func(loaded int) {
		runtime.EventsEmit(a.ctx, "dcload:uploadProgress", map[string]int{"loaded": loaded})
	}

	activeDomain, count, err := csv.UploadCsv(a.ctx, db, filePath, companyCode, division, domain, progressCb)
	if err != nil {
		return models.UploadResult{
			Success: false,
			Message: err.Error(),
			Domain:  activeDomain,
		}
	}
	return models.UploadResult{
		Success:   true,
		TotalRows: count,
		Message:   fmt.Sprintf("Successfully staged %d rows.", count),
		Domain:    activeDomain,
	}
}

// UploadCsvToTable uploads a CSV into an arbitrary already-existing staging table.
// targetTable must be a fully-qualified name such as "[FIN].[MY_TABLE]" or a bare name
// that ResolveTableName can resolve.  The staging table must already exist in the database.
func (a *App) UploadCsvToTable(filePath string, companyCode string, division string, targetTable string) models.UploadResult {
	if division == "" {
		division = "1"
	}
	if targetTable == "" {
		return models.UploadResult{Success: false, Message: "targetTable must not be empty", Domain: ""}
	}

	db, _, err := a.dbManager.GetDB()
	if err != nil {
		return models.UploadResult{Success: false, Message: err.Error(), Domain: targetTable}
	}

	progressCb := func(loaded int) {
		runtime.EventsEmit(a.ctx, "dcload:uploadProgress", map[string]int{"loaded": loaded})
	}

	// Pass targetTable as the preferredDomain; UploadCsv will route to uploadGenericCsv
	// because it won't match "inventory" or "sales_orders".
	activeDomain, count, err := csv.UploadCsv(a.ctx, db, filePath, companyCode, division, targetTable, progressCb)
	if err != nil {
		return models.UploadResult{Success: false, Message: err.Error(), Domain: activeDomain}
	}
	runtime.EventsEmit(a.ctx, "dcload:countsUpdated", map[string]string{"op": "upload", "table": targetTable})
	return models.UploadResult{
		Success:   true,
		TotalRows: count,
		Message:   fmt.Sprintf("Successfully staged %d rows into %s.", count, targetTable),
		Domain:    activeDomain,
	}
}

func (a *App) acquireExecLock(domain string) bool {
	key := strings.ToLower(strings.TrimSpace(domain))
	if key == "" {
		key = "inventory"
	}
	a.execMu.Lock()
	defer a.execMu.Unlock()
	if a.runningExec == nil {
		a.runningExec = make(map[string]bool)
	}
	if a.runningExec[key] {
		return false
	}
	a.runningExec[key] = true
	return true
}

func (a *App) releaseExecLock(domain string) {
	key := strings.ToLower(strings.TrimSpace(domain))
	if key == "" {
		key = "inventory"
	}
	a.execMu.Lock()
	defer a.execMu.Unlock()
	delete(a.runningExec, key)
}

func (a *App) ExecuteDryRun(domain string) (*models.DryRunResult, error) {
	if !a.acquireExecLock(domain) {
		return &models.DryRunResult{
			Success: false,
			Message: "An execution is already running for this domain. Please wait for it to complete.",
		}, nil
	}
	defer a.releaseExecLock(domain)

	script := a.scriptsMgr.GetScriptContent(domain, scripts.SlotDryRun)
	res, err := a.dbManager.ExecuteDryRun(a.ctx, domain, script)
	// Notify frontend so counts refresh immediately regardless of which view is active
	runtime.EventsEmit(a.ctx, "dcload:countsUpdated", map[string]string{"domain": domain, "op": "dryrun"})
	return res, err
}

func (a *App) ExecuteLoader(domain string) (*models.LoaderResult, error) {
	if !a.acquireExecLock(domain) {
		return &models.LoaderResult{
			Success: false,
			Message: "An execution is already running for this domain. Please wait for it to complete.",
		}, nil
	}
	defer a.releaseExecLock(domain)

	script := a.scriptsMgr.GetScriptContent(domain, scripts.SlotLoader)
	res, err := a.dbManager.ExecuteLoader(a.ctx, domain, script)
	// Notify frontend so counts refresh immediately regardless of which view is active
	runtime.EventsEmit(a.ctx, "dcload:countsUpdated", map[string]string{"domain": domain, "op": "loader"})
	return res, err
}

// ---------------------------------------------------------------------------
// Ross Connect: Apply Promotions (RS_APPLY_PROMOTIONS web service)
// ---------------------------------------------------------------------------

// ApplyPromotions calls the RS_APPLY_PROMOTIONS web service. It shares the
// sales_orders execution lock so it cannot overlap a dry run or loader run.
func (a *App) ApplyPromotions(cfg models.RossConnectConfig, req models.ApplyPromotionsRequest) *models.ApplyPromotionsResult {
	if !a.acquireExecLock("sales_orders") {
		return &models.ApplyPromotionsResult{
			Outcome:    "error",
			Message:    "An execution is already running for sales orders. Please wait for it to complete.",
			Simulate:   req.Simulate,
			Request:    req,
			Promotions: []models.PromotionResultRow{},
			Lines:      []models.PromotionLineRow{},
			Messages:   []models.RossMessage{},
			Summary:    models.PromotionSummary{ByStatus: map[string]int{}},
		}
	}
	defer a.releaseExecLock("sales_orders")
	return rossconnect.ApplyPromotions(a.ctx, cfg, req)
}

// DeactivatePromotions runs the Deactivate option of the Ross promotions
// screen through RS_APPLY_PROMOTIONS (TP_ACTION = DEACTIVATE): same checks
// (already inactive, in use on open orders/invoices/credits) and the same
// update (promotion and its customer/product associations). Simulate runs
// the checks only.
func (a *App) DeactivatePromotions(cfg models.RossConnectConfig, req models.ApplyPromotionsRequest) *models.ApplyPromotionsResult {
	req.Action = rossconnect.ActionDeactivate
	return a.ApplyPromotions(cfg, req)
}

// ---------------------------------------------------------------------------
// Ross Connect: Inventory Increase / Decrease V2
// ---------------------------------------------------------------------------

// ExecuteInventoryAdjustmentV2 calls RS_INCR_INVENTORY_V2 or
// RS_DECR_INVENTORY_V2. It shares the inventory execution lock so it cannot
// overlap a dry run or loader run.
func (a *App) ExecuteInventoryAdjustmentV2(cfg models.RossConnectConfig, req models.InventoryAdjustmentRequest) *models.InventoryAdjustmentResult {
	if !a.acquireExecLock("inventory") {
		return &models.InventoryAdjustmentResult{
			Outcome:   "error",
			Message:   "An execution is already running for inventory. Please wait for it to complete.",
			Direction: req.Direction,
			Request:   req,
			Lines:     []models.InventoryAdjustmentLine{},
			Chars:     []models.InventoryAdjustmentChar{},
			Messages:  []models.RossMessage{},
		}
	}
	defer a.releaseExecLock("inventory")
	return rossconnect.ExecuteInventoryAdjustmentV2(a.ctx, cfg, req)
}

// ---------------------------------------------------------------------------
// Ross Connect: DC Inventory Batch (RSI_RS_DC_INCREASE/DECREASE_INVENTORY)
// ---------------------------------------------------------------------------

// SelectAndParseDcInventoryWsCsv opens a CSV file picker and parses rows
// without mutating or defaulting per-row fields.
func (a *App) SelectAndParseDcInventoryWsCsv() (models.DcInventoryWsCsvResult, error) {
	filePath, err := runtime.OpenFileDialog(a.ctx, runtime.OpenDialogOptions{
		Title: "Select Inventory Adjustment CSV",
		Filters: []runtime.FileFilter{
			{DisplayName: "CSV Files (*.csv)", Pattern: "*.csv"},
			{DisplayName: "All Files (*.*)", Pattern: "*.*"},
		},
	})
	if err != nil {
		return models.DcInventoryWsCsvResult{}, err
	}
	if filePath == "" {
		return models.DcInventoryWsCsvResult{Canceled: true, Rows: []models.DcInventoryWsRow{}}, nil
	}
	rows, err := rossconnect.ParseDcInventoryWsCsv(filePath)
	if err != nil {
		return models.DcInventoryWsCsvResult{}, err
	}
	return models.DcInventoryWsCsvResult{
		Canceled: false,
		FileName: filepath.Base(filePath),
		Rows:     rows,
	}, nil
}

// ValidateDcInventoryWsBatch validates batch rows against structural rules and
// the Ross database (when connected).
func (a *App) ValidateDcInventoryWsBatch(direction string, defaultCompanyCode string, rows []models.DcInventoryWsRow) []models.DcInventoryWsRowValidation {
	return a.dbManager.ValidateDcInventoryWsRows(a.ctx, direction, defaultCompanyCode, rows)
}

// ExecuteDcInventoryWsBatch runs one SOAP call per row sequentially, emitting
// dc_inv_ws:progress events after each row.
func (a *App) ExecuteDcInventoryWsBatch(cfg models.RossConnectConfig, direction string, rows []models.DcInventoryWsRow) *models.DcInventoryWsBatchResult {
	start := time.Now()
	out := &models.DcInventoryWsBatchResult{
		Direction: direction,
		Total:     len(rows),
		StartedAt: start.Format(time.RFC3339),
		Rows:      make([]models.DcInventoryWsRowResult, 0, len(rows)),
	}
	if !a.acquireExecLock("inventory") {
		out.Failed = len(rows)
		for i, r := range rows {
			out.Rows = append(out.Rows, models.DcInventoryWsRowResult{
				RowIndex: i,
				Input:    r,
				Outcome:  "error",
				Message:  "Another inventory operation is already running. Please wait for it to complete.",
				Messages: []models.RossMessage{},
			})
		}
		out.DurationMs = time.Since(start).Milliseconds()
		return out
	}
	defer a.releaseExecLock("inventory")

	ctx, cancel := context.WithCancel(a.ctx)
	a.dcInvWsMu.Lock()
	a.dcInvWsCancel = cancel
	a.dcInvWsMu.Unlock()
	defer func() {
		cancel()
		a.dcInvWsMu.Lock()
		a.dcInvWsCancel = nil
		a.dcInvWsMu.Unlock()
	}()

	for i, row := range rows {
		if ctx.Err() != nil {
			out.Cancelled = true
			out.Skipped += len(rows) - i
			for j := i; j < len(rows); j++ {
				out.Rows = append(out.Rows, models.DcInventoryWsRowResult{
					RowIndex: j,
					Input:    rows[j],
					Outcome:  "skipped",
					Message:  "Cancelled by user.",
					Messages: []models.RossMessage{},
				})
			}
			break
		}

		res := rossconnect.ExecuteDcInventoryWsRow(ctx, cfg, direction, i, row)
		out.Rows = append(out.Rows, res)
		if res.Outcome == "info" {
			out.Succeeded++
		} else {
			out.Failed++
		}
		runtime.EventsEmit(a.ctx, "dc_inv_ws:progress", map[string]interface{}{
			"completed": i + 1,
			"total":     len(rows),
			"result":    res,
		})
	}

	out.DurationMs = time.Since(start).Milliseconds()
	return out
}

// CancelDcInventoryWsBatch cancels an in-progress inventory adjustment batch.
func (a *App) CancelDcInventoryWsBatch() {
	a.dcInvWsMu.Lock()
	cancel := a.dcInvWsCancel
	a.dcInvWsMu.Unlock()
	if cancel != nil {
		cancel()
	}
}

// ---------------------------------------------------------------------------
// Background promotion jobs. The SOAP call is fired in a goroutine and the
// UI polls the KAS_TP_PROMO_JOB* tables, so a run can take hours: the
// service keeps working on the server even if the HTTP call times out.
// ---------------------------------------------------------------------------

// promoJobTimeoutSeconds is the HTTP timeout of a background call. The
// progress comes from the database, so this only bounds the goroutine.
const promoJobTimeoutSeconds = 12 * 60 * 60

// promoJobStaleSeconds: a RUNNING job without progress for this long is
// treated as dead (the service process was stopped).
const promoJobStaleSeconds = 30 * 60

type promoJobCall struct {
	done    bool
	callErr string
	result  *models.ApplyPromotionsResult
}

func newPromoJobID() string {
	var b [2]byte
	_, _ = rand.Read(b[:])
	return "J" + time.Now().Format("060102150405") + hex.EncodeToString(b[:]) // 17 chars
}

// StartPromotionJob starts Apply Promotions as a background job and returns
// the job id at once. Poll GetPromotionJob for progress and results.
func (a *App) StartPromotionJob(cfg models.RossConnectConfig, req models.ApplyPromotionsRequest) (string, error) {
	req.Action = rossconnect.ActionApply
	if latest, err := a.dbManager.GetLatestPromotionJob(a.ctx, req.CompanyCode); err != nil {
		return "", fmt.Errorf("cannot read the promotion job table (run tp_apply_promotions_patch.dml?): %w", err)
	} else if latest != nil && (latest.Status == "RUNNING" || latest.Status == "QUEUED") &&
		latest.SecondsSinceUpdate < promoJobStaleSeconds {
		return "", fmt.Errorf("job %s is still running for company %s (%d of %d promotions done)",
			latest.JobID, latest.CompanyCode, latest.PromosDone, latest.PromosTotal)
	}
	if !a.acquireExecLock("sales_orders") {
		return "", fmt.Errorf("an execution is already running for sales orders, please wait for it to complete")
	}

	req.JobID = newPromoJobID()
	call := &promoJobCall{}
	a.jobsMu.Lock()
	a.jobCalls[req.JobID] = call
	a.jobsMu.Unlock()

	if cfg.TimeoutSeconds < promoJobTimeoutSeconds {
		cfg.TimeoutSeconds = promoJobTimeoutSeconds
	}
	go func() {
		defer a.releaseExecLock("sales_orders")
		res := rossconnect.ApplyPromotions(a.ctx, cfg, req)
		a.jobsMu.Lock()
		call.done = true
		call.result = res
		if res.Outcome == "error" || res.Outcome == "fatal" {
			call.callErr = res.Message
		}
		a.jobsMu.Unlock()
		runtime.EventsEmit(a.ctx, "dcload:promoJobCallEnded", map[string]string{"jobId": req.JobID})
	}()
	return req.JobID, nil
}

// GetPromotionJob returns the job progress, the promotion results, the
// messages after msgAfter and, when includeLines, the order lines.
func (a *App) GetPromotionJob(jobID string, msgAfter int, includeLines bool) (*models.PromotionJob, error) {
	j, err := a.dbManager.GetPromotionJob(a.ctx, jobID, msgAfter, includeLines)
	if err != nil {
		return nil, err
	}
	a.jobsMu.Lock()
	call := a.jobCalls[jobID]
	if call != nil && call.done {
		j.CallDone = true
		j.CallResult = call.result
		j.CallError = call.callErr
	}
	a.jobsMu.Unlock()
	if j.Result != nil {
		rossconnect.SummariseJobResult(j.Result, j.Status == "FAILED" || j.Status == "ABANDONED")
		switch j.Status {
		case "CANCELLED", "ABANDONED", "FAILED":
			j.Result.Message = j.Status + ": " + j.Result.Message
			if j.Message != "" {
				j.Result.Message += " " + j.Message
			}
		}
	}
	return j, nil
}

// GetLatestPromotionJob returns the newest job of the company (nil if none),
// so the dialog can re-attach to a run that is still going.
func (a *App) GetLatestPromotionJob(companyCode string) (*models.PromotionJob, error) {
	return a.dbManager.GetLatestPromotionJob(a.ctx, companyCode)
}

// CancelPromotionJob asks the service to stop before the next promotion.
func (a *App) CancelPromotionJob(jobID string) error {
	return a.dbManager.RequestPromotionJobCancel(a.ctx, jobID)
}

// AbandonPromotionJob closes a job whose service process is gone.
func (a *App) AbandonPromotionJob(jobID string) error {
	return a.dbManager.MarkPromotionJobAbandoned(a.ctx, jobID, "Marked abandoned from the loader (no progress).")
}

// TestRossConnect checks endpoint, credentials and service access with a
// simulate call on a promotion range that matches nothing. A reachable,
// authorised service answers with INFO and no promotions.
func (a *App) TestRossConnect(cfg models.RossConnectConfig, companyCode string) *models.ApplyPromotionsResult {
	if cfg.TimeoutSeconds <= 0 || cfg.TimeoutSeconds > 60 {
		cfg.TimeoutSeconds = 60
	}
	return rossconnect.ApplyPromotions(a.ctx, cfg, models.ApplyPromotionsRequest{
		CompanyCode:   companyCode,
		PromotionFrom: "~TEST~",
		PromotionTo:   "~TEST~",
		Simulate:      true,
	})
}

// ListPromotions returns TP_PROMOTIONS rows for the promotion picker.
func (a *App) ListPromotions(companyCode string, search string) ([]models.PromotionListItem, error) {
	return a.dbManager.ListPromotions(a.ctx, companyCode, search, 500)
}

func (a *App) QueryGrid(params models.GridQueryParams) (*models.GridQueryResult, error) {
	return a.dbManager.QueryGrid(a.ctx, params)
}

func (a *App) GetStagingCounts(domain string) models.GridCounts {
	counts, err := a.dbManager.GetStagingCounts(a.ctx, domain)
	if err != nil {
		return models.GridCounts{}
	}
	return counts
}

func (a *App) GetColumnDistinctValues(params models.DistinctValuesParams) (*models.DistinctValuesResult, error) {
	return a.dbManager.GetColumnDistinctValues(a.ctx, params)
}

func (a *App) ExportData(filter string, domain string) (string, error) {
	return a.dbManager.ExportData(a.ctx, filter, domain)
}

func (a *App) CleanInventoryTables() (*models.CleanTableResult, error) {
	script := a.scriptsMgr.GetScriptContent("inventory", scripts.SlotCleanTables)
	return a.dbManager.CleanInventoryTablesWithScript(a.ctx, script)
}

func (a *App) CleanSalesTables() (*models.CleanTableResult, error) {
	script := a.scriptsMgr.GetScriptContent("sales_orders", scripts.SlotCleanTables)
	return a.dbManager.CleanTablesWithScript(a.ctx, "sales_orders", script)
}

func (a *App) GetCleanPreview(domain string) (*models.CleanPreview, error) {
	if domain == "" {
		domain = "inventory"
	}
	return a.dbManager.GetCleanPreview(a.ctx, domain)
}

// Native File Dialogs
func (a *App) OpenFileDialog(title string, filterName string, extensions string) models.FileDialogResult {
	// Defensive swap if caller inverted filterName and extensions (e.g. pattern passed as filterName)
	if strings.Contains(filterName, "*") && !strings.Contains(extensions, "*") {
		filterName, extensions = extensions, filterName
	}
	if extensions == "" {
		extensions = "*.*"
	}
	if filterName == "" {
		filterName = "Files (" + extensions + ")"
	}

	path, err := runtime.OpenFileDialog(a.ctx, runtime.OpenDialogOptions{
		Title: title,
		Filters: []runtime.FileFilter{
			{DisplayName: filterName, Pattern: extensions},
			{DisplayName: "All Files (*.*)", Pattern: "*.*"},
		},
	})
	if err != nil || path == "" {
		return models.FileDialogResult{Canceled: true}
	}
	return models.FileDialogResult{
		Canceled: false,
		FilePath: path,
		FileName: filepath.Base(path),
	}
}

func (a *App) SaveFileDialog(defaultName string, content string) models.SaveFileResult {
	path, err := runtime.SaveFileDialog(a.ctx, runtime.SaveDialogOptions{
		DefaultFilename: defaultName,
		Title:           "Export CSV File",
		Filters: []runtime.FileFilter{
			{DisplayName: "CSV Files (*.csv)", Pattern: "*.csv;*.CSV"},
			{DisplayName: "All Files (*.*)", Pattern: "*.*"},
		},
	})
	if err != nil || path == "" {
		return models.SaveFileResult{Success: false, Error: "Canceled"}
	}

	if err := os.WriteFile(path, []byte(content), 0644); err != nil {
		return models.SaveFileResult{Success: false, FilePath: path, Error: err.Error()}
	}
	return models.SaveFileResult{Success: true, FilePath: path}
}

func (a *App) OpenLicenseFileDialog() models.LicenseFileResult {
	filePath, err := runtime.OpenFileDialog(a.ctx, runtime.OpenDialogOptions{
		Title: "Select Enterprise Ross License File (*.lic)",
		Filters: []runtime.FileFilter{
			{DisplayName: "Ross License (*.lic;*.json)", Pattern: "*.lic;*.json"},
			{DisplayName: "All Files (*.*)", Pattern: "*.*"},
		},
	})
	if err != nil || filePath == "" {
		return models.LicenseFileResult{Canceled: true}
	}

	content, err := os.ReadFile(filePath)
	if err != nil {
		return models.LicenseFileResult{Canceled: false, FilePath: filePath, Error: err.Error()}
	}

	return models.LicenseFileResult{
		Canceled:    false,
		FilePath:    filePath,
		FileName:    filepath.Base(filePath),
		FileContent: string(content),
	}
}

func (a *App) ReadFile(filePath string) (string, error) {
	data, err := os.ReadFile(filePath)
	if err != nil {
		return "", err
	}
	return string(data), nil
}

// Hardware Security & Licensing
func (a *App) GetMachineFingerprint() string {
	return license.GetMachineFingerprint()
}

func (a *App) RegenerateMachineFingerprint() string {
	return license.RegenerateMachineFingerprint()
}

func (a *App) GetLicenseStatus() models.LicenseStatus {
	return license.CheckCurrentLicenseStatus()
}

func (a *App) ActivateLicense(licenseJSON string) models.ActivateResult {
	ok, msg, status := license.ActivateLicense(licenseJSON)
	return models.ActivateResult{
		Success: ok,
		Message: msg,
		Status:  status,
	}
}

// RevokeLicense deletes the active license on disk and resets the session.
func (a *App) RevokeLicense() models.ActivateResult {
	ok, msg, status := license.RevokeCurrentLicense()
	return models.ActivateResult{
		Success: ok,
		Message: msg,
		Status:  status,
	}
}

// AuthenticateOperator validates the operator password against the active license.
func (a *App) AuthenticateOperator(password string) models.OperatorLoginResult {
	return license.AuthenticateOperator(password)
}

// LockOperatorSession clears the current operator session.
func (a *App) LockOperatorSession() models.LicenseStatus {
	return license.LockOperatorSession()
}

// SQL Script Customization Slots
func (a *App) GetAllSqlScripts(domain string) map[scripts.ScriptSlot]scripts.ScriptSlotInfo {
	return a.scriptsMgr.GetAllScriptsConfig(domain)
}

func (a *App) SetSqlScript(domain string, slot scripts.ScriptSlot, name string, filePath string, content string) scripts.ScriptSlotInfo {
	res := a.scriptsMgr.SetCustomScript(domain, slot, name, filePath, content)
	database.InvalidateSchemaCache(domain)
	return res
}

func (a *App) ResetSqlScript(domain string, slot scripts.ScriptSlot) scripts.ScriptSlotInfo {
	res := a.scriptsMgr.ResetScript(domain, slot)
	database.InvalidateSchemaCache(domain)
	return res
}

func (a *App) ClearAllSqlScripts(domain string) map[scripts.ScriptSlot]scripts.ScriptSlotInfo {
	res := a.scriptsMgr.ClearAllScripts(domain)
	database.InvalidateSchemaCache(domain)
	return res
}
