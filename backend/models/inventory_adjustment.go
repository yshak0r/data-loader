package models

// InventoryAdjustmentDirection selects RS_INCR_INVENTORY_V2 vs RS_DECR_INVENTORY_V2.
const (
	InventoryDirectionIncrease = "INCREASE"
	InventoryDirectionDecrease = "DECREASE"
)

// InventoryAdjustmentControl models one RS_INCR_INVENTORY_CONTROL_V2 or
// RS_DECR_INVENTORY_CONTROL_V2 row.
type InventoryAdjustmentControl struct {
	CompanyCode            string `json:"companyCode"`
	MovementCode           string `json:"movementCode"`
	TransNumber            string `json:"transNumber"`
	MovementDate           string `json:"movementDate"`
	TransactionDescription string `json:"transactionDescription"`
	CostCenter             string `json:"costCenter"`
	Division               string `json:"division"`
}

// InventoryAdjustmentLine models one RS_INCREASE_INVENTORY_LINES or
// RS_DECREASE_INVENTORY_LINES row.
type InventoryAdjustmentLine struct {
	SequenceLinkNumber string `json:"sequenceLinkNumber"`
	LineNumber         string `json:"lineNumber"`
	Warehouse          string `json:"warehouse"`
	PartCode           string `json:"partCode"`
	IcStatusCode       string `json:"icStatusCode"`
	IcLotNumber        string `json:"icLotNumber"`
	BinLocation        string `json:"binLocation"`
	MhNumber           string `json:"mhNumber"`
	Uom1               string `json:"uom1"`
	Quantity1          string `json:"quantity1"`
	Uom2               string `json:"uom2"`
	Quantity2          string `json:"quantity2"`

	// Increase-specific fields
	UnitCost          string `json:"unitCost"`
	CreationDate      string `json:"creationDate"`
	ManufacturingDate string `json:"manufacturingDate"`
	ExpiryDate        string `json:"expiryDate"`
	BestBeforeDate    string `json:"bestBeforeDate"`
	IcRetestDate      string `json:"icRetestDate"`
	IcVendorLotNumber string `json:"icVendorLotNumber"`
	QualityDocNbr     string `json:"qualityDocNbr"`
	CreditCode        string `json:"creditCode"`
	CreditAcc         string `json:"creditAcc"`

	// Decrease-specific fields
	DebitCode string `json:"debitCode"`
	DebitAcc  string `json:"debitAcc"`
}

// InventoryAdjustmentChar models one RS_INCREASE_INVENTORY_CHARS row.
type InventoryAdjustmentChar struct {
	SequenceLinkNumber    string `json:"sequenceLinkNumber"`
	CharacteristicCode    string `json:"characteristicCode"`
	CharacteristicText    string `json:"characteristicText"`
	CharacteristicNumeric string `json:"characteristicNumeric"`
}

// InventoryAdjustmentRequest is the input to ExecuteInventoryAdjustmentV2.
type InventoryAdjustmentRequest struct {
	Direction string                     `json:"direction"`
	Control   InventoryAdjustmentControl `json:"control"`
	Lines     []InventoryAdjustmentLine  `json:"lines"`
	Chars     []InventoryAdjustmentChar  `json:"chars"`
}

// InventoryAdjustmentResult is what the app returns to the UI after a V2 call.
// Outcome: "info" (clean), "warn" (partial/warning), "fatal" (Ross reported
// failure), or "error" (validation/network/SOAP/parse failure).
type InventoryAdjustmentResult struct {
	Outcome       string                      `json:"outcome"`
	ErrorOccurred string                      `json:"errorOccurred"`
	Message       string                      `json:"message"`
	Direction     string                      `json:"direction"`
	Service       string                      `json:"service"`
	Request       InventoryAdjustmentRequest  `json:"request"`
	Control       *InventoryAdjustmentControl `json:"control"`
	Lines         []InventoryAdjustmentLine   `json:"lines"`
	Chars         []InventoryAdjustmentChar   `json:"chars"`
	Messages      []RossMessage               `json:"messages"`
	DurationMs    int64                       `json:"durationMs"`
	StartedAt     string                      `json:"startedAt"`
	RawRequest    string                      `json:"rawRequest"`
	RawResponse   string                      `json:"rawResponse"`
}
