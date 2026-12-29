package rossconnect

import (
	"encoding/csv"
	"fmt"
	"io"
	"os"
	"strings"

	"dc-loader-wails/backend/models"
)

var dcInvWsHeaderAliases = map[string]string{
	"COMPANY_CODE":        "COMPANY_CODE",
	"COMPANY":             "COMPANY_CODE",
	"DIVISION":            "DIVISION",
	"WAREHOUSE":           "WAREHOUSE",
	"WH":                  "WAREHOUSE",
	"MOVEMENT_CODE":       "MOVEMENT_CODE",
	"MOVEMENT":            "MOVEMENT_CODE",
	"PART_CODE":           "PART_CODE",
	"PART":                "PART_CODE",
	"ITEM":                "PART_CODE",
	"IC_LOT_NUMBER":       "IC_LOT_NUMBER",
	"LOT_NUMBER":          "IC_LOT_NUMBER",
	"LOT":                 "IC_LOT_NUMBER",
	"DC_LICENSE_PLATE_ID": "DC_LICENSE_PLATE_ID",
	"LICENSE_PLATE_ID":    "DC_LICENSE_PLATE_ID",
	"LPN":                 "DC_LICENSE_PLATE_ID",
	"BIN_LOCATION":        "BIN_LOCATION",
	"BIN":                 "BIN_LOCATION",
	"MANUFACTURING_DATE":  "MANUFACTURING_DATE",
	"MFG_DATE":            "MANUFACTURING_DATE",
	"UOM_1":               "UOM_1",
	"PRIMARY_UOM":         "UOM_1",
	"QUANTITY_1":          "QUANTITY_1",
	"QTY_1":               "QUANTITY_1",
	"PRIMARY_QTY":         "QUANTITY_1",
	"UOM_2":               "UOM_2",
	"SECONDARY_UOM":       "UOM_2",
	"QUANTITY_2":          "QUANTITY_2",
	"QTY_2":               "QUANTITY_2",
	"SECONDARY_QTY":       "QUANTITY_2",
}

// ParseDcInventoryWsCsv reads a CSV file into []DcInventoryWsRow without
// mutating or defaulting per-row fields.
func ParseDcInventoryWsCsv(filePath string) ([]models.DcInventoryWsRow, error) {
	f, err := os.Open(filePath)
	if err != nil {
		return nil, fmt.Errorf("failed to open CSV file: %w", err)
	}
	defer f.Close()

	r := csv.NewReader(f)
	r.TrimLeadingSpace = true
	r.FieldsPerRecord = -1

	headers, err := r.Read()
	if err != nil {
		if err == io.EOF {
			return nil, fmt.Errorf("CSV file is empty")
		}
		return nil, fmt.Errorf("failed to read CSV header: %w", err)
	}

	colMap := make(map[int]string, len(headers))
	for i, h := range headers {
		norm := strings.ToUpper(strings.TrimSpace(strings.TrimPrefix(h, "\ufeff")))
		norm = strings.ReplaceAll(norm, " ", "_")
		if canonical, ok := dcInvWsHeaderAliases[norm]; ok {
			colMap[i] = canonical
		}
	}
	if len(colMap) == 0 {
		return nil, fmt.Errorf("no recognized columns found in CSV header")
	}

	var rows []models.DcInventoryWsRow
	for {
		rec, err := r.Read()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("failed to read CSV row: %w", err)
		}
		var row models.DcInventoryWsRow
		nonEmpty := false
		for i, val := range rec {
			field, ok := colMap[i]
			if !ok {
				continue
			}
			v := strings.TrimSpace(val)
			if v != "" {
				nonEmpty = true
			}
			switch field {
			case "COMPANY_CODE":
				row.CompanyCode = v
			case "DIVISION":
				row.Division = v
			case "WAREHOUSE":
				row.Warehouse = v
			case "MOVEMENT_CODE":
				row.MovementCode = strings.ToUpper(v)
			case "PART_CODE":
				row.PartCode = v
			case "IC_LOT_NUMBER":
				row.IcLotNumber = strings.ToUpper(v)
			case "DC_LICENSE_PLATE_ID":
				row.DcLicensePlateID = strings.ToUpper(v)
			case "BIN_LOCATION":
				row.BinLocation = v
			case "MANUFACTURING_DATE":
				row.ManufacturingDate = strings.ToUpper(v)
			case "UOM_1":
				row.Uom1 = strings.ToUpper(v)
			case "QUANTITY_1":
				row.Quantity1 = v
			case "UOM_2":
				row.Uom2 = strings.ToUpper(v)
			case "QUANTITY_2":
				row.Quantity2 = v
			}
		}
		if nonEmpty {
			rows = append(rows, row)
		}
	}
	if len(rows) == 0 {
		return nil, fmt.Errorf("CSV file contains no data rows")
	}
	return rows, nil
}
