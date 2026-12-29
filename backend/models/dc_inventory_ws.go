package models

// DcInventoryWsRow models one record for RSI_RS_DC_INCREASE_INVENTORY or
// RSI_RS_DC_DECREASE_INVENTORY (13 fields).
type DcInventoryWsRow struct {
	CompanyCode       string `json:"companyCode"`
	Division          string `json:"division"`
	Warehouse         string `json:"warehouse"`
	MovementCode      string `json:"movementCode"`
	PartCode          string `json:"partCode"`
	IcLotNumber       string `json:"icLotNumber"`
	DcLicensePlateID  string `json:"dcLicensePlateId"`
	BinLocation       string `json:"binLocation"`
	ManufacturingDate string `json:"manufacturingDate"`
	Uom1              string `json:"uom1"`
	Quantity1         string `json:"quantity1"`
	Uom2              string `json:"uom2"`
	Quantity2         string `json:"quantity2"`
}

// DcInventoryWsRowValidation holds the pre-flight validation result for one row.
type DcInventoryWsRowValidation struct {
	RowIndex int      `json:"rowIndex"`
	Valid    bool     `json:"valid"`
	Errors   []string `json:"errors"`
	Warnings []string `json:"warnings"`
}

// DcInventoryWsRowResult holds the SOAP execution outcome for one row.
type DcInventoryWsRowResult struct {
	RowIndex    int               `json:"rowIndex"`
	Input       DcInventoryWsRow  `json:"input"`
	ReturnedRow *DcInventoryWsRow `json:"returnedRow"`
	Outcome     string            `json:"outcome"` // "info" | "warn" | "fatal" | "error" | "skipped"
	Message     string            `json:"message"`
	Messages    []RossMessage     `json:"messages"`
	DurationMs  int64             `json:"durationMs"`
	RawRequest  string            `json:"rawRequest"`
	RawResponse string            `json:"rawResponse"`
}

// DcInventoryWsBatchResult summarizes a batch run across N rows.
type DcInventoryWsBatchResult struct {
	Direction  string                   `json:"direction"`
	Total      int                      `json:"total"`
	Succeeded  int                      `json:"succeeded"`
	Failed     int                      `json:"failed"`
	Skipped    int                      `json:"skipped"`
	Cancelled  bool                     `json:"cancelled"`
	DurationMs int64                    `json:"durationMs"`
	StartedAt  string                   `json:"startedAt"`
	Rows       []DcInventoryWsRowResult `json:"rows"`
}

// DcInventoryWsCsvResult holds the result of picking and parsing a CSV batch file.
type DcInventoryWsCsvResult struct {
	Canceled bool               `json:"canceled"`
	FileName string             `json:"fileName"`
	Rows     []DcInventoryWsRow `json:"rows"`
}
