package rossconnect

import (
	"context"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	"dc-loader-wails/backend/models"
)

const (
	ServiceIncrInventoryV2 = "RS_INCR_INVENTORY_V2"
	ServiceDecrInventoryV2 = "RS_DECR_INVENTORY_V2"

	TableIncrControlV2 = "RS_INCR_INVENTORY_CONTROL_V2"
	TableDecrControlV2 = "RS_DECR_INVENTORY_CONTROL_V2"
	TableIncrLines     = "RS_INCREASE_INVENTORY_LINES"
	TableDecrLines     = "RS_DECREASE_INVENTORY_LINES"
	TableIncrChars     = "RS_INCREASE_INVENTORY_CHARS"

	MovementAddQty = "ADDQTY"
	MovementSubQty = "SUBQTY"
)

func resolveInventoryV2Direction(dir string) (string, string, error) {
	switch strings.ToUpper(strings.TrimSpace(dir)) {
	case models.InventoryDirectionIncrease:
		return models.InventoryDirectionIncrease, ServiceIncrInventoryV2, nil
	case models.InventoryDirectionDecrease:
		return models.InventoryDirectionDecrease, ServiceDecrInventoryV2, nil
	default:
		return "", "", fmt.Errorf("invalid inventory adjustment direction %q (must be INCREASE or DECREASE)", dir)
	}
}

// ValidateInventoryAdjustmentRequest checks required fields before calling Ross Connect.
func ValidateInventoryAdjustmentRequest(req models.InventoryAdjustmentRequest) error {
	dir, _, err := resolveInventoryV2Direction(req.Direction)
	if err != nil {
		return err
	}
	if strings.TrimSpace(req.Control.CompanyCode) == "" {
		return fmt.Errorf("COMPANY_CODE is required")
	}
	if strings.TrimSpace(req.Control.MovementCode) == "" {
		return fmt.Errorf("MOVEMENT_CODE is required")
	}
	if len(req.Lines) == 0 {
		return fmt.Errorf("at least one inventory line is required")
	}
	for i, l := range req.Lines {
		n := i + 1
		if strings.TrimSpace(l.Warehouse) == "" {
			return fmt.Errorf("line %d: WAREHOUSE is required", n)
		}
		if strings.TrimSpace(l.PartCode) == "" {
			return fmt.Errorf("line %d: PART_CODE is required", n)
		}
		if strings.TrimSpace(l.IcStatusCode) == "" {
			return fmt.Errorf("line %d: IC_STATUS_CODE is required", n)
		}
		if dir == models.InventoryDirectionDecrease {
			st := strings.ToUpper(strings.TrimSpace(l.IcStatusCode))
			if st == "QC" || st == "QR" {
				return fmt.Errorf("line %d: RS_DECR_INVENTORY_V2 does not support decreasing %s status", n, st)
			}
		}
		if strings.TrimSpace(l.Uom1) == "" {
			return fmt.Errorf("line %d: UOM_1 is required", n)
		}
		if strings.TrimSpace(l.Quantity1) == "" || atof(l.Quantity1) <= 0 {
			return fmt.Errorf("line %d: QUANTITY_1 must be greater than 0", n)
		}
	}
	return nil
}

// BuildInventoryAdjustmentV2Method builds the RS_INCR_INVENTORY_V2 or
// RS_DECR_INVENTORY_V2 <method> document.
func BuildInventoryAdjustmentV2Method(cfg models.RossConnectConfig, req models.InventoryAdjustmentRequest) (string, string, error) {
	dir, service, err := resolveInventoryV2Direction(req.Direction)
	if err != nil {
		return "", "", err
	}
	ns := cfg.MethodNamespace
	if ns == "" {
		ns = DefaultMethodNamespace
	}
	db := cfg.Database
	if db == "" {
		db = DefaultDatabase
	}

	movCode := strings.ToUpper(strings.TrimSpace(req.Control.MovementCode))
	ctrlRow := []Field{
		{"COMPANY_CODE", strings.TrimSpace(req.Control.CompanyCode)},
		{"MOVEMENT_CODE", movCode},
		{"TRANS_NUMBER", strings.TrimSpace(req.Control.TransNumber)},
		{"MOVEMENT_DATE", strings.TrimSpace(req.Control.MovementDate)},
		{"TRANSACTION_DESCRIPTION", strings.TrimSpace(req.Control.TransactionDescription)},
		{"COST_CENTER", strings.TrimSpace(req.Control.CostCenter)},
		{"DIVISION", strings.TrimSpace(req.Control.Division)},
	}

	params := []Param{
		{"ERROR_OCCURRED", "0"},
		{"XML_TAGS", "1"},
		{"ROW_SELECT_COUNT", "0"},
	}

	if dir == models.InventoryDirectionIncrease {
		lineRows := make([][]Field, 0, len(req.Lines))
		for i, l := range req.Lines {
			seq := strings.TrimSpace(l.SequenceLinkNumber)
			if seq == "" {
				seq = strconv.Itoa(i + 1)
			}
			lotNumber := strings.TrimSpace(l.IcLotNumber)
			if lotNumber == "" {
				lotNumber = "#"
			}
			lineRow := []Field{
				{"SEQUENCE_LINK_NUMBER", seq},
				{"LINE_NUMBER", strings.TrimSpace(l.LineNumber)},
				{"WAREHOUSE", strings.TrimSpace(l.Warehouse)},
				{"PART_CODE", strings.TrimSpace(l.PartCode)},
				{"IC_STATUS_CODE", strings.TrimSpace(l.IcStatusCode)},
				{"IC_LOT_NUMBER", lotNumber},
				{"BIN_LOCATION", strings.TrimSpace(l.BinLocation)},
				{"MH_NUMBER", strings.TrimSpace(l.MhNumber)},
				{"UOM_1", strings.TrimSpace(l.Uom1)},
				{"QUANTITY_1", strings.TrimSpace(l.Quantity1)},
				{"UOM_2", strings.TrimSpace(l.Uom2)},
				{"QUANTITY_2", strings.TrimSpace(l.Quantity2)},
				{"UNIT_COST", strings.TrimSpace(l.UnitCost)},
				{"CREATION_DATE", strings.TrimSpace(l.CreationDate)},
				{"MANUFACTURING_DATE", strings.TrimSpace(l.ManufacturingDate)},
				{"EXPIRY_DATE", strings.TrimSpace(l.ExpiryDate)},
				{"BEST_BEFORE_DATE", strings.TrimSpace(l.BestBeforeDate)},
				{"IC_RETEST_DATE", strings.TrimSpace(l.IcRetestDate)},
				{"IC_VENDOR_LOT_NUMBER", strings.TrimSpace(l.IcVendorLotNumber)},
				{"QUALITY_DOC_NBR", strings.TrimSpace(l.QualityDocNbr)},
			}
			// For user-defined movements, IC_S_L_ADD_SUBTRACT_INVENTORY resolves GL
			// accounts from the movement code and rejects differing user values.
			if movCode == MovementAddQty {
				lineRow = append(lineRow,
					Field{"CREDIT_CODE", strings.TrimSpace(l.CreditCode)},
					Field{"CREDIT_ACC", strings.TrimSpace(l.CreditAcc)},
				)
			}
			lineRows = append(lineRows, lineRow)
		}

		tables := []Table{
			{Name: TableIncrControlV2, Rows: [][]Field{ctrlRow}},
			{Name: TableIncrLines, Rows: lineRows},
		}
		if len(req.Chars) > 0 {
			charRows := make([][]Field, 0, len(req.Chars))
			for _, c := range req.Chars {
				charRows = append(charRows, []Field{
					{"SEQUENCE_LINK_NUMBER", strings.TrimSpace(c.SequenceLinkNumber)},
					{"CHARACTERISTIC_CODE", strings.TrimSpace(c.CharacteristicCode)},
					{"CHARACTERISTIC_TEXT", strings.TrimSpace(c.CharacteristicText)},
					{"CHARACTERISTIC_NUMERIC", strings.TrimSpace(c.CharacteristicNumeric)},
				})
			}
			tables = append(tables, Table{Name: TableIncrChars, Rows: charRows})
		}
		return BuildMethodXML(ns, db, service, params, tables), service, nil
	}

	// DECREASE
	lineRows := make([][]Field, 0, len(req.Lines))
	for i, l := range req.Lines {
		seq := strings.TrimSpace(l.SequenceLinkNumber)
		if seq == "" {
			seq = strconv.Itoa(i + 1)
		}
		lineRow := []Field{
			{"SEQUENCE_LINK_NUMBER", seq},
			{"LINE_NUMBER", strings.TrimSpace(l.LineNumber)},
			{"WAREHOUSE", strings.TrimSpace(l.Warehouse)},
			{"PART_CODE", strings.TrimSpace(l.PartCode)},
			{"IC_STATUS_CODE", strings.TrimSpace(l.IcStatusCode)},
			{"IC_LOT_NUMBER", strings.TrimSpace(l.IcLotNumber)},
			{"BIN_LOCATION", strings.TrimSpace(l.BinLocation)},
			{"MH_NUMBER", strings.TrimSpace(l.MhNumber)},
			{"UOM_1", strings.TrimSpace(l.Uom1)},
			{"QUANTITY_1", strings.TrimSpace(l.Quantity1)},
			{"UOM_2", strings.TrimSpace(l.Uom2)},
			{"QUANTITY_2", strings.TrimSpace(l.Quantity2)},
		}
		// Standard IC_S_L_ADD_SUBTRACT_INVENTORY (NON_DC_MOVE_DEC_LINES) compares
		// DEBIT_CODE against #MC_GL_CREDIT_CODE for user-defined movements, so
		// DEBIT_CODE / DEBIT_ACC must only be sent for SUBQTY.
		if movCode == MovementSubQty {
			lineRow = append(lineRow,
				Field{"DEBIT_CODE", strings.TrimSpace(l.DebitCode)},
				Field{"DEBIT_ACC", strings.TrimSpace(l.DebitAcc)},
			)
		}
		lineRows = append(lineRows, lineRow)
	}
	tables := []Table{
		{Name: TableDecrControlV2, Rows: [][]Field{ctrlRow}},
		{Name: TableDecrLines, Rows: lineRows},
	}
	return BuildMethodXML(ns, db, service, params, tables), service, nil
}

// MapInventoryAdjustmentV2 maps a parsed <method> response into InventoryAdjustmentResult.
func MapInventoryAdjustmentV2(m *MethodResult, out *models.InventoryAdjustmentResult) {
	out.ErrorOccurred = m.Params["ERROR_OCCURRED"]

	ctrlTable := TableIncrControlV2
	linesTable := TableIncrLines
	if out.Direction == models.InventoryDirectionDecrease {
		ctrlTable = TableDecrControlV2
		linesTable = TableDecrLines
	}

	ctrlRows, hasCtrl := m.Tables[ctrlTable]
	if hasCtrl && len(ctrlRows) > 0 {
		r := ctrlRows[0]
		out.Control = &models.InventoryAdjustmentControl{
			CompanyCode:            r["COMPANY_CODE"],
			MovementCode:           r["MOVEMENT_CODE"],
			TransNumber:            r["TRANS_NUMBER"],
			MovementDate:           r["MOVEMENT_DATE"],
			TransactionDescription: r["TRANSACTION_DESCRIPTION"],
			CostCenter:             r["COST_CENTER"],
			Division:               r["DIVISION"],
		}
	}

	lineRows, hasLines := m.Tables[linesTable]
	out.Lines = make([]models.InventoryAdjustmentLine, 0, len(lineRows))
	for _, r := range lineRows {
		out.Lines = append(out.Lines, models.InventoryAdjustmentLine{
			SequenceLinkNumber: r["SEQUENCE_LINK_NUMBER"],
			LineNumber:         r["LINE_NUMBER"],
			Warehouse:          r["WAREHOUSE"],
			PartCode:           r["PART_CODE"],
			IcStatusCode:       r["IC_STATUS_CODE"],
			IcLotNumber:        r["IC_LOT_NUMBER"],
			BinLocation:        r["BIN_LOCATION"],
			MhNumber:           r["MH_NUMBER"],
			Uom1:               r["UOM_1"],
			Quantity1:          r["QUANTITY_1"],
			Uom2:               r["UOM_2"],
			Quantity2:          r["QUANTITY_2"],
			UnitCost:           r["UNIT_COST"],
			CreationDate:       r["CREATION_DATE"],
			ManufacturingDate:  r["MANUFACTURING_DATE"],
			ExpiryDate:         r["EXPIRY_DATE"],
			BestBeforeDate:     r["BEST_BEFORE_DATE"],
			IcRetestDate:       r["IC_RETEST_DATE"],
			IcVendorLotNumber:  r["IC_VENDOR_LOT_NUMBER"],
			QualityDocNbr:      r["QUALITY_DOC_NBR"],
			CreditCode:         r["CREDIT_CODE"],
			CreditAcc:          r["CREDIT_ACC"],
			DebitCode:          r["DEBIT_CODE"],
			DebitAcc:           r["DEBIT_ACC"],
		})
	}

	if out.Direction == models.InventoryDirectionIncrease {
		charRows := m.Tables[TableIncrChars]
		out.Chars = make([]models.InventoryAdjustmentChar, 0, len(charRows))
		for _, r := range charRows {
			out.Chars = append(out.Chars, models.InventoryAdjustmentChar{
				SequenceLinkNumber:    r["SEQUENCE_LINK_NUMBER"],
				CharacteristicCode:    r["CHARACTERISTIC_CODE"],
				CharacteristicText:    r["CHARACTERISTIC_TEXT"],
				CharacteristicNumeric: r["CHARACTERISTIC_NUMERIC"],
			})
		}
	}

	msgs := m.Tables[TableMessages]
	out.Messages = make([]models.RossMessage, 0, len(msgs))
	for _, r := range msgs {
		out.Messages = append(out.Messages, models.RossMessage{
			Number:    r["RS_MESSAGE_NUMBER"],
			Text:      r["RS_MESSAGE_TEXT"],
			Severity:  atoi(r["RS_MESSAGE_SEVERITY"]),
			Sequence:  atoi(r["RS_SEQUENCE"]),
			SortOrder: atoi(r["RS_SORT_ORDER"]),
		})
	}
	sort.SliceStable(out.Messages, func(i, j int) bool {
		return out.Messages[i].SortOrder < out.Messages[j].SortOrder
	})

	switch {
	case out.ErrorOccurred == "0" || out.ErrorOccurred == "":
		out.Outcome = "info"
	case !hasCtrl && !hasLines:
		out.Outcome = "fatal"
	default:
		out.Outcome = "warn"
	}
	out.Message = inventoryAdjustmentSummaryMessage(out)
}

func inventoryAdjustmentSummaryMessage(out *models.InventoryAdjustmentResult) string {
	label := "Inventory Increase V2"
	if out.Direction == models.InventoryDirectionDecrease {
		label = "Inventory Decrease V2"
	}
	if out.Outcome == "fatal" || out.Outcome == "warn" {
		for _, msg := range out.Messages {
			if msg.Number != "P_02973" && msg.Number != "P_02761" && msg.Text != "" {
				if out.Outcome == "fatal" {
					return label + " failed: " + msg.Text
				}
				return label + " completed with warnings: " + msg.Text
			}
		}
		if out.Outcome == "fatal" {
			return label + " failed. See messages."
		}
		return label + " completed with warnings. See messages."
	}
	tx := ""
	if out.Control != nil && strings.TrimSpace(out.Control.TransNumber) != "" {
		tx = " (Trans #" + strings.TrimSpace(out.Control.TransNumber) + ")"
	}
	return fmt.Sprintf("%s completed%s: %d line(s) processed.", label, tx, len(out.Lines))
}

// ExecuteInventoryAdjustmentV2 calls RS_INCR_INVENTORY_V2 or RS_DECR_INVENTORY_V2.
// Call failures are returned as Outcome "error" rather than a Go error.
func ExecuteInventoryAdjustmentV2(ctx context.Context, cfg models.RossConnectConfig, req models.InventoryAdjustmentRequest) *models.InventoryAdjustmentResult {
	start := time.Now()
	dir, service, dirErr := resolveInventoryV2Direction(req.Direction)
	out := &models.InventoryAdjustmentResult{
		Direction: dir,
		Service:   service,
		Request:   req,
		StartedAt: start.Format(time.RFC3339),
		Lines:     []models.InventoryAdjustmentLine{},
		Chars:     []models.InventoryAdjustmentChar{},
		Messages:  []models.RossMessage{},
	}
	fail := func(err error) *models.InventoryAdjustmentResult {
		out.Outcome = "error"
		out.Message = err.Error()
		out.DurationMs = time.Since(start).Milliseconds()
		return out
	}
	if dirErr != nil {
		return fail(dirErr)
	}
	if err := ValidateInventoryAdjustmentRequest(req); err != nil {
		return fail(err)
	}

	methodXML, _, err := BuildInventoryAdjustmentV2Method(cfg, req)
	if err != nil {
		return fail(err)
	}
	envelope := BuildEnvelope(cfg, methodXML)
	out.RawRequest = MaskPassword(envelope, cfg.Password)

	body, err := Post(ctx, cfg, envelope)
	out.RawResponse = body
	if err != nil {
		return fail(err)
	}
	doc, err := ExtractResult(body)
	if err != nil {
		return fail(err)
	}
	m, err := ParseMethod(doc)
	if err != nil {
		return fail(err)
	}
	MapInventoryAdjustmentV2(m, out)
	out.DurationMs = time.Since(start).Milliseconds()
	return out
}
