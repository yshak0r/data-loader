package models

// RossConnectConfig holds the Ross Connect (SOAP) web service settings.
// EndpointURL / SoapAction address the ConnectService.asmx web service;
// Host / Port / Username / Password / Application are the ExecuteXML
// body fields that tell Connect which Ross server and application to use.
type RossConnectConfig struct {
	EndpointURL     string `json:"endpointUrl"`
	SoapAction      string `json:"soapAction"`
	Host            string `json:"host"`
	Port            string `json:"port"`
	Username        string `json:"username"`
	Password        string `json:"password"`
	Application     string `json:"application"`
	MethodNamespace string `json:"methodNamespace"`
	Database        string `json:"database"`
	TimeoutSeconds  int    `json:"timeoutSeconds"`
}

// ApplyPromotionsRequest is one RS_TP_APPLY_PROMO_REQUEST row.
// Blank range fields mean "no limit".
type ApplyPromotionsRequest struct {
	CompanyCode   string `json:"companyCode"`
	ProgramFrom   string `json:"programFrom"`
	ProgramTo     string `json:"programTo"`
	PromotionFrom string `json:"promotionFrom"`
	PromotionTo   string `json:"promotionTo"`
	Simulate      bool   `json:"simulate"`
	// Action is "" / "APPLY" (activate and apply) or "DEACTIVATE" (the
	// Deactivate menu option of the Ross promotions screen).
	Action string `json:"action"`
	// JobID, when set, runs the call as a background job: the service
	// also writes its progress and results to the KAS_TP_PROMO_JOB* tables.
	JobID string `json:"jobId"`
}

// PromotionResultRow is one TP_APPLY_PROMOTIONS_VT row returned by the service.
type PromotionResultRow struct {
	CompanyCode     string `json:"companyCode"`
	ProgramID       string `json:"programId"`
	PromotionCode   string `json:"promotionCode"`
	Description     string `json:"description"`
	PromotionStatus string `json:"promotionStatus"`
	ApplyStatus     string `json:"applyStatus"`
	ApplyStatusDesc string `json:"applyStatusDesc"`
	LinesQualified  int    `json:"linesQualified"`
	LinesApplied    int    `json:"linesApplied"`
	LinesFailed     int    `json:"linesFailed"`
}

// RossMessage is one RS_SYS_MESSAGES row.
type RossMessage struct {
	Number    string `json:"number"`
	Text      string `json:"text"`
	Severity  int    `json:"severity"`
	Sequence  int    `json:"sequence"`
	SortOrder int    `json:"sortOrder"`
}

// PromotionSummary aggregates the result rows for the UI banner.
type PromotionSummary struct {
	Total          int            `json:"total"`
	ByStatus       map[string]int `json:"byStatus"`
	LinesQualified int            `json:"linesQualified"`
	LinesApplied   int            `json:"linesApplied"`
	LinesFailed    int            `json:"linesFailed"`
}

// ApplyPromotionsResult is what the app returns to the UI after a call.
// Outcome: "info" (clean), "warn" (some promotions not fully applied),
// "fatal" (the service reported it could not run) or "error" (the call
// itself failed: network, HTTP, SOAP fault or unreadable response).
type ApplyPromotionsResult struct {
	Outcome       string                 `json:"outcome"`
	ErrorOccurred string                 `json:"errorOccurred"`
	Message       string                 `json:"message"`
	Simulate      bool                   `json:"simulate"`
	Request       ApplyPromotionsRequest `json:"request"`
	Promotions    []PromotionResultRow   `json:"promotions"`
	Lines         []PromotionLineRow     `json:"lines"`
	Messages      []RossMessage          `json:"messages"`
	Summary       PromotionSummary       `json:"summary"`
	DurationMs    int64                  `json:"durationMs"`
	StartedAt     string                 `json:"startedAt"`
	RawRequest    string                 `json:"rawRequest"`
	RawResponse   string                 `json:"rawResponse"`
}

// PromotionLineRow is one TP_APPLY_PROMO_LINES_VT row: a qualified order
// line and its calculated discount (the Ross preview grid).
type PromotionLineRow struct {
	PromotionCode       string  `json:"promotionCode"`
	Division            string  `json:"division"`
	OrderNumber         string  `json:"orderNumber"`
	OrderLineNumber     string  `json:"orderLineNumber"`
	CustomerNumber      string  `json:"customerNumber"`
	Warehouse           string  `json:"warehouse"`
	PartCode            string  `json:"partCode"`
	PriceType           string  `json:"priceType"`
	PriceDate           string  `json:"priceDate"`
	OrderQuantity       float64 `json:"orderQuantity"`
	UnitSales           string  `json:"unitSales"`
	PriceQuantity       float64 `json:"priceQuantity"`
	UnitPrice           string  `json:"unitPrice"`
	SalesPrice          float64 `json:"salesPrice"`
	LineValue           float64 `json:"lineValue"`
	CurrentDiscount     float64 `json:"currentDiscount"`
	NewDiscount         float64 `json:"newDiscount"`
	LineDiscountPercent float64 `json:"lineDiscountPercent"`
	LineTax             float64 `json:"lineTax"`
}

// PromotionListItem is a TP_PROMOTIONS row for the promotion picker.
type PromotionListItem struct {
	ProgramID      string `json:"programId"`
	PromotionCode  string `json:"promotionCode"`
	Description    string `json:"description"`
	Status         string `json:"status"`
	EffectiveStart string `json:"effectiveStart"`
	EffectiveEnd   string `json:"effectiveEnd"`
}

// PromotionJob is a snapshot of a background Apply Promotions job, read
// from the KAS_TP_PROMO_JOB* tables while the SOAP call is still running.
type PromotionJob struct {
	JobID            string `json:"jobId"`
	CompanyCode      string `json:"companyCode"`
	Action           string `json:"action"`
	Simulate         bool   `json:"simulate"`
	Status           string `json:"status"` // QUEUED RUNNING DONE FAILED CANCELLED ABANDONED
	CancelRequested  bool   `json:"cancelRequested"`
	PromosTotal      int    `json:"promosTotal"`
	PromosDone       int    `json:"promosDone"`
	CurrentPromotion string `json:"currentPromotion"`
	Message          string `json:"message"`
	StartedAt        string `json:"startedAt"`
	UpdatedAt        string `json:"updatedAt"`
	EndedAt          string `json:"endedAt"`
	// SecondsSinceUpdate is measured on the database server clock.
	SecondsSinceUpdate int `json:"secondsSinceUpdate"`
	// Found is false while the service has not registered the job yet.
	Found bool `json:"found"`
	// CallError is set when the SOAP call itself failed before the service
	// could register the job (bad credentials, endpoint down...).
	CallError string `json:"callError"`
	// CallDone is true once the SOAP call of this process has returned.
	CallDone bool `json:"callDone"`
	// CallResult is the SOAP answer once the call has returned (includes
	// the raw request/response and any service error).
	CallResult *ApplyPromotionsResult `json:"callResult"`
	// Result holds the rows saved so far (lines only when requested).
	Result *ApplyPromotionsResult `json:"result"`
	// LastMessageNo is the highest message number returned; pass it back
	// as msgAfter to fetch only new messages.
	LastMessageNo int `json:"lastMessageNo"`
}
