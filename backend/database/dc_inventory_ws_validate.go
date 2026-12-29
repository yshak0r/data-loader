package database

import (
	"context"
	"database/sql"
	"fmt"
	"strconv"
	"strings"
	"time"

	"dc-loader-wails/backend/models"
)

const rossDateLayout = "02-Jan-2006"

func parseRossDateUpper(s string) (time.Time, error) {
	t, err := time.Parse(rossDateLayout, strings.ToUpper(strings.TrimSpace(s)))
	if err != nil {
		return time.Time{}, err
	}
	return t, nil
}

// ValidateDcInventoryWsRows validates batch rows against structural rules and,
// when SQL Server is connected, mirrors the validation logic of
// DCC_S_L_INCREASE_INVENTORY / DCC_S_L_DECREASE_INVENTORY.
func (m *Manager) ValidateDcInventoryWsRows(ctx context.Context, direction string, defaultCompanyCode string, rows []models.DcInventoryWsRow) []models.DcInventoryWsRowValidation {
	dir := strings.ToUpper(strings.TrimSpace(direction))
	results := make([]models.DcInventoryWsRowValidation, len(rows))

	db, _, dbErr := m.GetDB()
	dbConnected := dbErr == nil && db != nil
	now := time.Now()
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)

	for i, row := range rows {
		res := models.DcInventoryWsRowValidation{
			RowIndex: i,
			Valid:    true,
			Errors:   []string{},
			Warnings: []string{},
		}

		// 1. Structural / required-field checks
		if strings.TrimSpace(row.Warehouse) == "" {
			res.Errors = append(res.Errors, "Warehouse is required.")
		}
		if strings.TrimSpace(row.MovementCode) == "" {
			res.Errors = append(res.Errors, "Movement Code is required.")
		}
		if strings.TrimSpace(row.PartCode) == "" {
			res.Errors = append(res.Errors, "Part Code is required.")
		}
		if strings.TrimSpace(row.Uom1) == "" {
			res.Errors = append(res.Errors, "Primary UOM is required.")
		}
		qty1, qty1Err := strconv.ParseFloat(strings.TrimSpace(row.Quantity1), 64)
		if strings.TrimSpace(row.Quantity1) == "" || qty1Err != nil || qty1 <= 0 {
			res.Errors = append(res.Errors, "Primary Quantity must be a number greater than 0.")
		}
		if q2s := strings.TrimSpace(row.Quantity2); q2s != "" {
			if q2, err := strconv.ParseFloat(q2s, 64); err != nil || q2 < 0 {
				res.Errors = append(res.Errors, "Secondary Quantity must be a valid non-negative number.")
			}
		}
		var mfgDate time.Time
		hasMfgDate := false
		if ds := strings.TrimSpace(row.ManufacturingDate); ds != "" {
			parsed, err := parseRossDateUpper(ds)
			if err != nil {
				res.Errors = append(res.Errors, "Manufacturing Date must be in DD-MMM-YYYY format (e.g. 22-DEC-2026).")
			} else {
				hasMfgDate = true
				mfgDate = parsed
				if parsed.After(today) {
					res.Errors = append(res.Errors, "Manufacturing Date cannot be in the future.")
				}
			}
		}

		if !dbConnected {
			if len(res.Errors) == 0 {
				res.Warnings = append(res.Warnings, "Database not connected: master data checks were skipped.")
			}
			res.Valid = len(res.Errors) == 0
			results[i] = res
			continue
		}

		if len(res.Errors) > 0 {
			res.Valid = false
			results[i] = res
			continue
		}

		// 2. Database dry-run checks mirroring DCC_S_L_INCREASE / DECREASE_INVENTORY
		comp := strings.TrimSpace(row.CompanyCode)
		if comp == "" {
			comp = strings.TrimSpace(defaultCompanyCode)
		}
		if comp == "" {
			res.Errors = append(res.Errors, "Company Code is required for database validation.")
			res.Valid = false
			results[i] = res
			continue
		}

		wh := strings.TrimSpace(row.Warehouse)
		part := strings.TrimSpace(row.PartCode)
		mov := strings.ToUpper(strings.TrimSpace(row.MovementCode))
		div := strings.TrimSpace(row.Division)
		lot := strings.ToUpper(strings.TrimSpace(row.IcLotNumber))
		lpn := strings.ToUpper(strings.TrimSpace(row.DcLicensePlateID))

		// Company check
		var compCount int
		if err := db.QueryRowContext(ctx, `SELECT COUNT(1) FROM [FIN].[COMPANY_CONTROLS] WHERE COMPANY_CODE = @p1`, comp).Scan(&compCount); err == nil && compCount == 0 {
			res.Errors = append(res.Errors, fmt.Sprintf("Company %q was not found.", comp))
		}

		// Warehouse check (DATA_CAPTURE_IN_USE, ACTIVATE_MODULE, DISCONTINUE_FLAG, DIVISION)
		var dcInUse, activateMod, discontFlag, whDiv string
		whErr := db.QueryRowContext(ctx, `
			SELECT
				UPPER(LTRIM(RTRIM(ISNULL(DATA_CAPTURE_IN_USE, '')))),
				UPPER(LTRIM(RTRIM(ISNULL(ACTIVATE_MODULE, '')))),
				UPPER(LTRIM(RTRIM(ISNULL(DISCONTINUE_FLAG, '')))),
				LTRIM(RTRIM(ISNULL(DIVISION, '')))
			FROM [FIN].[WAREHOUSE_CONTROLS]
			WHERE COMPANY_CODE = @p1 AND WAREHOUSE = @p2 AND STATUS_FLAG <> 'D'`,
			comp, wh).Scan(&dcInUse, &activateMod, &discontFlag, &whDiv)
		if whErr == sql.ErrNoRows {
			res.Errors = append(res.Errors, fmt.Sprintf("Warehouse %q does not exist for company %s.", wh, comp))
		} else if whErr == nil {
			if dcInUse != "Y" {
				res.Errors = append(res.Errors, fmt.Sprintf("Data Capture is not enabled for warehouse %q.", wh))
			}
			if activateMod != "Y" {
				res.Errors = append(res.Errors, fmt.Sprintf("Inventory module is not active for warehouse %q.", wh))
			}
			if discontFlag == "Y" {
				res.Errors = append(res.Errors, fmt.Sprintf("Warehouse %q is discontinued.", wh))
			}
			if div == "" {
				div = whDiv
			}
		}

		// Division check (AP_CONTROLS or AR_CONTROLS)
		if div == "" {
			res.Errors = append(res.Errors, "Division is blank and not configured on the warehouse.")
		} else {
			var divCount int
			err := db.QueryRowContext(ctx, `
				SELECT
					(SELECT COUNT(1) FROM [FIN].[AP_CONTROLS] WHERE COMPANY_CODE = @p1 AND AP_DIVISION = @p2) +
					(SELECT COUNT(1) FROM [FIN].[AR_CONTROLS] WHERE COMPANY_CODE = @p1 AND DIVISION = @p2)`,
				comp, div).Scan(&divCount)
			if err == nil && divCount == 0 {
				res.Errors = append(res.Errors, fmt.Sprintf("Division %q is invalid for company %s.", div, comp))
			}
		}

		// Movement Code check (user-defined single-operator movement matching direction)
		var movType string
		var op1, op2 float64
		movErr := db.QueryRowContext(ctx, `
			SELECT
				UPPER(LTRIM(RTRIM(ISNULL(MOVEMENT_TYPE, '')))),
				ISNULL(IC_QUANTITY_OPERATOR_1, 0),
				ISNULL(IC_QUANTITY_OPERATOR_2, 0)
			FROM [FIN].[INVENTORY_MOVEMENTS_CONTROL]
			WHERE COMPANY_CODE = @p1 AND MOVEMENT_CODE = @p2`,
			comp, mov).Scan(&movType, &op1, &op2)
		if movErr == sql.ErrNoRows {
			res.Errors = append(res.Errors, fmt.Sprintf("Movement Code %q does not exist.", mov))
		} else if movErr == nil {
			if movType != "" && movType != "U" {
				res.Errors = append(res.Errors, fmt.Sprintf("Movement Code %q must be a user-defined movement.", mov))
			}
			if op2 != 0 {
				res.Errors = append(res.Errors, fmt.Sprintf("Movement Code %q is a two-operator transfer and cannot be used here.", mov))
			}
			if dir == models.InventoryDirectionIncrease && op1 <= 0 {
				res.Errors = append(res.Errors, fmt.Sprintf("Movement Code %q is not an increase movement.", mov))
			}
			if dir == models.InventoryDirectionDecrease && op1 >= 0 {
				res.Errors = append(res.Errors, fmt.Sprintf("Movement Code %q is not a decrease movement.", mov))
			}
		}

		// Product Warehouse check
		var batchesExist, autoBatches, batchReplenish, uomControl string
		pwErr := db.QueryRowContext(ctx, `
			SELECT
				UPPER(LTRIM(RTRIM(ISNULL(pm.BATCHES_EXIST, '')))),
				UPPER(LTRIM(RTRIM(ISNULL(pw.AUTO_NUMBER_BATCHES_FLAG, '')))),
				UPPER(LTRIM(RTRIM(ISNULL(pw.BATCH_REPLENISH_ALLOWED, '')))),
				UPPER(LTRIM(RTRIM(ISNULL(pm.IC_PRODUCT_UOM_CONTROL, ''))))
			FROM [FIN].[PRODUCT_WAREHOUSE] pw
			INNER JOIN [FIN].[PRODUCT_MASTER] pm
				ON pm.COMPANY_CODE = pw.COMPANY_CODE AND pm.PART_CODE = pw.PART_CODE
			WHERE pw.COMPANY_CODE = @p1 AND pw.WAREHOUSE = @p2 AND pw.PART_CODE = @p3`,
			comp, wh, part).Scan(&batchesExist, &autoBatches, &batchReplenish, &uomControl)
		if pwErr == sql.ErrNoRows {
			res.Errors = append(res.Errors, fmt.Sprintf("Part %q is not set up in warehouse %q.", part, wh))
		} else if pwErr == nil {
			if uomControl != "" && uomControl != "S" && (strings.TrimSpace(row.Uom2) == "" || strings.TrimSpace(row.Quantity2) == "") {
				res.Warnings = append(res.Warnings, "Part uses dual/catchweight UOM control; Secondary UOM and Quantity may be required.")
			}

			if dir == models.InventoryDirectionIncrease && batchesExist == "Y" {
				if lot == "" {
					if autoBatches != "Y" {
						res.Errors = append(res.Errors, "Lot Number is required for this lot-controlled part.")
					} else if !hasMfgDate {
						res.Errors = append(res.Errors, "Manufacturing Date is required when creating a new lot.")
					}
				} else {
					var lotCount int
					_ = db.QueryRowContext(ctx, `
						SELECT COUNT(1) FROM [FIN].[PART_BATCHES]
						WHERE COMPANY_CODE = @p1 AND WAREHOUSE = @p2 AND PART_CODE = @p3 AND IC_LOT_NUMBER = @p4`,
						comp, wh, part, lot).Scan(&lotCount)
					if lotCount == 0 {
						if autoBatches == "Y" && batchReplenish == "Y" && lot != "#" {
							res.Errors = append(res.Errors, fmt.Sprintf("Lot %q does not exist (auto-lot numbering is enabled; leave blank for auto-lot).", lot))
						} else if !hasMfgDate {
							res.Errors = append(res.Errors, "Manufacturing Date is required for a new lot.")
						}
					} else if batchReplenish == "N" {
						res.Errors = append(res.Errors, fmt.Sprintf("Lot %q is not replenishable.", lot))
					}
					_ = mfgDate
				}
			}

			if dir == models.InventoryDirectionDecrease {
				if lpn != "" {
					var lpnCount int
					_ = db.QueryRowContext(ctx, `
						SELECT COUNT(1)
						FROM [FIN].[DC_LICENSE_PLATES] h
						INNER JOIN [FIN].[DC_LICENSE_PLATE_LINES] l
							ON l.COMPANY_CODE = h.COMPANY_CODE AND l.DC_LICENSE_PLATE_ID = h.DC_LICENSE_PLATE_ID
						WHERE h.COMPANY_CODE = @p1
						  AND h.WAREHOUSE = @p2
						  AND h.DC_LICENSE_PLATE_ID = @p3
						  AND l.PART_CODE = @p4
						  AND l.IC_STATUS_CODE = 'QOH'
						  AND (@p5 = '' OR l.IC_LOT_NUMBER = @p5)
						  AND l.QUANTITY >= @p6`,
						comp, wh, lpn, part, lot, qty1).Scan(&lpnCount)
					if lpnCount == 0 {
						res.Errors = append(res.Errors, fmt.Sprintf("LPN %q does not have enough QOH stock for part %q.", lpn, part))
					}
				} else {
					var availQty float64
					_ = db.QueryRowContext(ctx, `
						SELECT ISNULL(SUM(l.QUANTITY), 0)
						FROM [FIN].[DC_LICENSE_PLATES] h
						INNER JOIN [FIN].[DC_LICENSE_PLATE_LINES] l
							ON l.COMPANY_CODE = h.COMPANY_CODE AND l.DC_LICENSE_PLATE_ID = h.DC_LICENSE_PLATE_ID
						WHERE h.COMPANY_CODE = @p1
						  AND h.WAREHOUSE = @p2
						  AND l.PART_CODE = @p3
						  AND l.IC_STATUS_CODE = 'QOH'
						  AND (@p4 = '' OR l.IC_LOT_NUMBER = @p4)`,
						comp, wh, part, lot).Scan(&availQty)
					if availQty < qty1 {
						res.Errors = append(res.Errors, fmt.Sprintf("Insufficient QOH LPN stock (available: %.4g, requested: %.4g).", availQty, qty1))
					}
				}
			}
		}

		res.Valid = len(res.Errors) == 0
		results[i] = res
	}

	return results
}
