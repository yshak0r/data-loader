package rossconnect

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"time"

	"dc-loader-wails/backend/models"
)

const (
	ServiceDcIncrInventory = "RSI_RS_DC_INCREASE_INVENTORY"
	ServiceDcDecrInventory = "RSI_RS_DC_DECREASE_INVENTORY"
)

func resolveDcInventoryWsService(dir string) (string, string, error) {
	switch strings.ToUpper(strings.TrimSpace(dir)) {
	case models.InventoryDirectionIncrease:
		return models.InventoryDirectionIncrease, ServiceDcIncrInventory, nil
	case models.InventoryDirectionDecrease:
		return models.InventoryDirectionDecrease, ServiceDcDecrInventory, nil
	default:
		return "", "", fmt.Errorf("invalid direction %q (must be INCREASE or DECREASE)", dir)
	}
}

// BuildDcInventoryWsMethod builds the <method> XML document for a single
// RSI_RS_DC_INCREASE_INVENTORY or RSI_RS_DC_DECREASE_INVENTORY row.
// The Ross service strictly requires exactly 1 record per call.
func BuildDcInventoryWsMethod(cfg models.RossConnectConfig, dir string, row models.DcInventoryWsRow) (string, string, error) {
	_, service, err := resolveDcInventoryWsService(dir)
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

	fields := []Field{
		{"COMPANY_CODE", strings.TrimSpace(row.CompanyCode)},
		{"DIVISION", strings.TrimSpace(row.Division)},
		{"WAREHOUSE", strings.TrimSpace(row.Warehouse)},
		{"MOVEMENT_CODE", strings.ToUpper(strings.TrimSpace(row.MovementCode))},
		{"PART_CODE", strings.TrimSpace(row.PartCode)},
		{"IC_LOT_NUMBER", strings.ToUpper(strings.TrimSpace(row.IcLotNumber))},
		{"DC_LICENSE_PLATE_ID", strings.ToUpper(strings.TrimSpace(row.DcLicensePlateID))},
		{"BIN_LOCATION", strings.TrimSpace(row.BinLocation)},
		{"MANUFACTURING_DATE", strings.ToUpper(strings.TrimSpace(row.ManufacturingDate))},
		{"UOM_1", strings.ToUpper(strings.TrimSpace(row.Uom1))},
		{"QUANTITY_1", strings.TrimSpace(row.Quantity1)},
		{"UOM_2", strings.ToUpper(strings.TrimSpace(row.Uom2))},
		{"QUANTITY_2", strings.TrimSpace(row.Quantity2)},
	}

	params := []Param{
		{"ERROR_OCCURRED", "0"},
		{"XML_TAGS", "1"},
		{"ROW_SELECT_COUNT", "0"},
	}

	return BuildMethodXML(ns, db, service, params, []Table{
		{Name: service, Rows: [][]Field{fields}},
	}), service, nil
}

// MapDcInventoryWsResponse maps a parsed <method> response into DcInventoryWsRowResult.
func MapDcInventoryWsResponse(m *MethodResult, service string, out *models.DcInventoryWsRowResult) {
	errParam := m.Params["ERROR_OCCURRED"]

	rows, hasRow := m.Tables[service]
	if hasRow && len(rows) > 0 {
		r := rows[0]
		out.ReturnedRow = &models.DcInventoryWsRow{
			CompanyCode:       r["COMPANY_CODE"],
			Division:          r["DIVISION"],
			Warehouse:         r["WAREHOUSE"],
			MovementCode:      r["MOVEMENT_CODE"],
			PartCode:          r["PART_CODE"],
			IcLotNumber:       r["IC_LOT_NUMBER"],
			DcLicensePlateID:  r["DC_LICENSE_PLATE_ID"],
			BinLocation:       r["BIN_LOCATION"],
			ManufacturingDate: r["MANUFACTURING_DATE"],
			Uom1:              r["UOM_1"],
			Quantity1:         r["QUANTITY_1"],
			Uom2:              r["UOM_2"],
			Quantity2:         r["QUANTITY_2"],
		}
	}

	msgs := m.Tables[TableMessages]
	out.Messages = make([]models.RossMessage, 0, len(msgs))
	hasFatalMsg := false
	for _, r := range msgs {
		num := strings.ToUpper(strings.TrimSpace(r["RS_MESSAGE_NUMBER"]))
		sev := atoi(r["RS_MESSAGE_SEVERITY"])
		if sev > 0 || num == "P_02973" || num == "P_22917" || num == "P_22790" {
			hasFatalMsg = true
		}
		out.Messages = append(out.Messages, models.RossMessage{
			Number:    r["RS_MESSAGE_NUMBER"],
			Text:      r["RS_MESSAGE_TEXT"],
			Severity:  sev,
			Sequence:  atoi(r["RS_SEQUENCE"]),
			SortOrder: atoi(r["RS_SORT_ORDER"]),
		})
	}
	sort.SliceStable(out.Messages, func(i, j int) bool {
		return out.Messages[i].SortOrder < out.Messages[j].SortOrder
	})

	if (errParam == "0" || errParam == "") && !hasFatalMsg {
		out.Outcome = "info"
	} else {
		out.Outcome = "fatal"
	}

	out.Message = dcInventoryWsRowMessage(out)
}

func dcInventoryWsRowMessage(out *models.DcInventoryWsRowResult) string {
	if out.Outcome == "info" {
		parts := []string{"Completed"}
		if out.ReturnedRow != nil {
			if lpn := strings.TrimSpace(out.ReturnedRow.DcLicensePlateID); lpn != "" {
				parts = append(parts, "LPN "+lpn)
			}
			if lot := strings.TrimSpace(out.ReturnedRow.IcLotNumber); lot != "" {
				parts = append(parts, "Lot "+lot)
			}
		}
		return strings.Join(parts, " — ")
	}
	for _, m := range out.Messages {
		if m.Severity > 0 && m.Text != "" && m.Number != "P_02973" {
			return m.Text
		}
	}
	for _, m := range out.Messages {
		if m.Text != "" && m.Number != "P_02973" {
			return m.Text
		}
	}
	return "Processing failed. See messages."
}

// ExecuteDcInventoryWsRow executes one RSI_RS_DC_INCREASE_INVENTORY or
// RSI_RS_DC_DECREASE_INVENTORY SOAP call for a single row.
func ExecuteDcInventoryWsRow(ctx context.Context, cfg models.RossConnectConfig, dir string, rowIndex int, row models.DcInventoryWsRow) models.DcInventoryWsRowResult {
	start := time.Now()
	out := models.DcInventoryWsRowResult{
		RowIndex: rowIndex,
		Input:    row,
		Messages: []models.RossMessage{},
	}
	fail := func(err error) models.DcInventoryWsRowResult {
		out.Outcome = "error"
		out.Message = err.Error()
		out.DurationMs = time.Since(start).Milliseconds()
		return out
	}

	methodXML, service, err := BuildDcInventoryWsMethod(cfg, dir, row)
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
	MapDcInventoryWsResponse(m, service, &out)
	out.DurationMs = time.Since(start).Milliseconds()
	return out
}
