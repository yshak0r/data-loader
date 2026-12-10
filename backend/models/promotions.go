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
	Messages      []RossMessage          `json:"messages"`
	Summary       PromotionSummary       `json:"summary"`
	DurationMs    int64                  `json:"durationMs"`
	StartedAt     string                 `json:"startedAt"`
	RawRequest    string                 `json:"rawRequest"`
	RawResponse   string                 `json:"rawResponse"`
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
