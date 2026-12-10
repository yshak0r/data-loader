// Package rossconnect calls Ross Connect (ConnectService.asmx, SOAP 1.1)
// ExecuteXML web methods. It builds the <method> request document, wraps it
// in the SOAP envelope, posts it, and parses the <method> document returned
// inside ExecuteXMLResult.
package rossconnect

import (
	"bytes"
	"context"
	"encoding/xml"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"dc-loader-wails/backend/models"
)

const (
	DefaultSoapAction      = "http://rossinc.com/webservices/ExecuteXML"
	DefaultMethodNamespace = "http://www.rossinc.com/DataCollection_Suite.xsd"
	DefaultDatabase        = "DEFAULT"
	DefaultTimeoutSeconds  = 600

	ServiceApplyPromotions = "RS_APPLY_PROMOTIONS"
	TableApplyRequest      = "RS_TP_APPLY_PROMO_REQUEST"
	TableApplyResults      = "TP_APPLY_PROMOTIONS_VT"
	TableApplyLines        = "TP_APPLY_PROMO_LINES_VT"
	TableMessages          = "RS_SYS_MESSAGES"

	ActionApply      = "APPLY"
	ActionDeactivate = "DEACTIVATE"

	maskedPassword = "********"
)

// ---------------------------------------------------------------------------
// Request building
// ---------------------------------------------------------------------------

// Param is a <parameter> of the <method> document.
type Param struct {
	Name  string
	Value string
}

// Field is one column of a table row; order is preserved.
type Field struct {
	Name  string
	Value string
}

// Table is a <table> of the <method> document.
type Table struct {
	Name string
	Rows [][]Field
}

func escape(s string) string {
	var b bytes.Buffer
	_ = xml.EscapeText(&b, []byte(s))
	return b.String()
}

// BuildMethodXML builds the <method> document Ross Connect expects.
func BuildMethodXML(namespace, database, method string, params []Param, tables []Table) string {
	var b strings.Builder
	b.WriteString(`<method`)
	if namespace != "" {
		b.WriteString(` xmlns="` + escape(namespace) + `"`)
	}
	b.WriteString(` name="` + escape(method) + `">`)
	b.WriteString(`<database>` + escape(database) + `</database>`)
	b.WriteString(`<parameters>`)
	for _, p := range params {
		b.WriteString(`<parameter><name>` + escape(p.Name) + `</name><value>` + escape(p.Value) + `</value></parameter>`)
	}
	b.WriteString(`</parameters><tables>`)
	for _, t := range tables {
		b.WriteString(`<table name="` + escape(t.Name) + `"><data>`)
		for i, row := range t.Rows {
			b.WriteString(`<row number="` + strconv.Itoa(i+1) + `">`)
			for _, f := range row {
				if f.Value == "" {
					b.WriteString(`<` + f.Name + `/>`)
				} else {
					b.WriteString(`<` + f.Name + `>` + escape(f.Value) + `</` + f.Name + `>`)
				}
			}
			b.WriteString(`</row>`)
		}
		b.WriteString(`</data></table>`)
	}
	b.WriteString(`</tables></method>`)
	return b.String()
}

// cdata wraps s in CDATA, splitting any "]]>" so the section stays valid.
func cdata(s string) string {
	return "<![CDATA[" + strings.ReplaceAll(s, "]]>", "]]]]><![CDATA[>") + "]]>"
}

// BuildEnvelope wraps a <method> document in the SOAP 1.1 ExecuteXML envelope.
func BuildEnvelope(cfg models.RossConnectConfig, methodXML string) string {
	var b strings.Builder
	b.WriteString(`<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:web="http://rossinc.com/webservices/">`)
	b.WriteString(`<soapenv:Header/><soapenv:Body><web:ExecuteXML>`)
	b.WriteString(`<web:host>` + escape(cfg.Host) + `</web:host>`)
	b.WriteString(`<web:port>` + escape(cfg.Port) + `</web:port>`)
	b.WriteString(`<web:username>` + escape(cfg.Username) + `</web:username>`)
	b.WriteString(`<web:password>` + escape(cfg.Password) + `</web:password>`)
	b.WriteString(`<web:application>` + escape(cfg.Application) + `</web:application>`)
	b.WriteString(`<web:methodXML>` + cdata(methodXML) + `</web:methodXML>`)
	b.WriteString(`</web:ExecuteXML></soapenv:Body></soapenv:Envelope>`)
	return b.String()
}

// MaskPassword hides the password in an envelope so it can be shown or logged.
func MaskPassword(envelope, password string) string {
	if password == "" {
		return envelope
	}
	envelope = strings.ReplaceAll(envelope, "<web:password>"+escape(password)+"</web:password>",
		"<web:password>"+maskedPassword+"</web:password>")
	return envelope
}

// BuildApplyPromotionsMethod builds the RS_APPLY_PROMOTIONS <method> document.
func BuildApplyPromotionsMethod(cfg models.RossConnectConfig, req models.ApplyPromotionsRequest) string {
	simulate := "N"
	if req.Simulate {
		simulate = "Y"
	}
	ns := cfg.MethodNamespace
	if ns == "" {
		ns = DefaultMethodNamespace
	}
	db := cfg.Database
	if db == "" {
		db = DefaultDatabase
	}
	row := []Field{
		{"COMPANY_CODE", strings.TrimSpace(req.CompanyCode)},
		{"TP_PROGRAM_FROM", strings.TrimSpace(req.ProgramFrom)},
		{"TP_PROGRAM_TO", strings.TrimSpace(req.ProgramTo)},
		{"TP_PROMOTION_FROM", strings.TrimSpace(req.PromotionFrom)},
		{"TP_PROMOTION_TO", strings.TrimSpace(req.PromotionTo)},
		{"TP_SIMULATE", simulate},
	}
	// TP_ACTION is only sent for a deactivation, so apply calls keep
	// working against a service without the field.
	if action := strings.ToUpper(strings.TrimSpace(req.Action)); action != "" && action != ActionApply {
		row = append(row, Field{"TP_ACTION", action})
	}
	// TP_JOB_ID is only sent for background jobs.
	if job := strings.TrimSpace(req.JobID); job != "" {
		row = append(row, Field{"TP_JOB_ID", job})
	}
	return BuildMethodXML(ns, db, ServiceApplyPromotions,
		[]Param{
			{"ERROR_OCCURRED", "0"},
			{"XML_TAGS", "1"},
			{"ROW_SELECT_COUNT", "0"},
		},
		[]Table{{
			Name: TableApplyRequest,
			Rows: [][]Field{row},
		}})
}

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

// CallError is a failure of the call itself (not a business result).
type CallError struct{ Msg string }

func (e *CallError) Error() string { return e.Msg }

// Post sends the envelope and returns the raw response body.
func Post(ctx context.Context, cfg models.RossConnectConfig, envelope string) (string, error) {
	if strings.TrimSpace(cfg.EndpointURL) == "" {
		return "", &CallError{"Ross Connect endpoint URL is not configured."}
	}
	timeout := cfg.TimeoutSeconds
	if timeout <= 0 {
		timeout = DefaultTimeoutSeconds
	}
	ctx, cancel := context.WithTimeout(ctx, time.Duration(timeout)*time.Second)
	defer cancel()

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimSpace(cfg.EndpointURL), strings.NewReader(envelope))
	if err != nil {
		return "", &CallError{fmt.Sprintf("Invalid endpoint URL: %v", err)}
	}
	action := cfg.SoapAction
	if action == "" {
		action = DefaultSoapAction
	}
	httpReq.Header.Set("Content-Type", "text/xml;charset=UTF-8")
	httpReq.Header.Set("SOAPAction", `"`+strings.Trim(action, `"`)+`"`)

	resp, err := http.DefaultClient.Do(httpReq)
	if err != nil {
		if ctx.Err() == context.DeadlineExceeded {
			return "", &CallError{fmt.Sprintf("Ross Connect did not answer within %d seconds.", timeout)}
		}
		return "", &CallError{fmt.Sprintf("Could not reach Ross Connect: %v", err)}
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return "", &CallError{fmt.Sprintf("Failed to read Ross Connect response: %v", err)}
	}
	text := string(body)

	// A SOAP fault usually comes with HTTP 500: report the fault text.
	if fault := parseFault(text); fault != "" {
		return text, &CallError{"Ross Connect SOAP fault: " + fault}
	}
	if resp.StatusCode != http.StatusOK {
		return text, &CallError{fmt.Sprintf("Ross Connect returned HTTP %d: %s", resp.StatusCode, snippet(text, 300))}
	}
	return text, nil
}

func snippet(s string, n int) string {
	s = strings.TrimSpace(s)
	if len(s) > n {
		return s[:n] + "..."
	}
	return s
}

// ---------------------------------------------------------------------------
// Response parsing
// ---------------------------------------------------------------------------

type soapEnvelope struct {
	Body struct {
		Fault *struct {
			FaultString string `xml:"faultstring"`
			Reason      struct {
				Text string `xml:"Text"`
			} `xml:"Reason"`
		} `xml:"Fault"`
		Response *struct {
			Result string `xml:"ExecuteXMLResult"`
		} `xml:"ExecuteXMLResponse"`
	} `xml:"Body"`
}

func parseFault(body string) string {
	var env soapEnvelope
	if err := xml.Unmarshal([]byte(body), &env); err != nil || env.Body.Fault == nil {
		return ""
	}
	if s := strings.TrimSpace(env.Body.Fault.FaultString); s != "" {
		return s
	}
	return strings.TrimSpace(env.Body.Fault.Reason.Text)
}

// ExtractResult returns the text of ExecuteXMLResult (the <method> document).
func ExtractResult(body string) (string, error) {
	var env soapEnvelope
	if err := xml.Unmarshal([]byte(body), &env); err != nil {
		return "", &CallError{fmt.Sprintf("Response is not a valid SOAP envelope: %v", err)}
	}
	if env.Body.Fault != nil {
		return "", &CallError{"Ross Connect SOAP fault: " + parseFault(body)}
	}
	if env.Body.Response == nil {
		return "", &CallError{"Response has no ExecuteXMLResult."}
	}
	return strings.TrimSpace(env.Body.Response.Result), nil
}

type xmlField struct {
	XMLName xml.Name
	Value   string `xml:",chardata"`
}

type xmlMethod struct {
	Name       string `xml:"name,attr"`
	Parameters []struct {
		Name  string `xml:"name"`
		Value string `xml:"value"`
	} `xml:"parameters>parameter"`
	Tables []struct {
		Name string `xml:"name,attr"`
		Rows []struct {
			Fields []xmlField `xml:",any"`
		} `xml:"data>row"`
	} `xml:"tables>table"`
}

// MethodResult is the parsed <method> document: parameters and tables,
// each row as a column-name -> trimmed-value map.
type MethodResult struct {
	Name   string
	Params map[string]string
	Tables map[string][]map[string]string
}

// ParseMethod parses the <method> document returned in ExecuteXMLResult.
// Connect returns plain error text instead of XML for some failures
// (unknown procedure, no access): that text is returned as the error.
func ParseMethod(doc string) (*MethodResult, error) {
	doc = strings.TrimSpace(doc)
	if doc == "" {
		return nil, &CallError{"Ross Connect returned an empty result."}
	}
	if !strings.HasPrefix(doc, "<") {
		return nil, &CallError{"Ross Connect: " + snippet(doc, 500)}
	}
	var m xmlMethod
	if err := xml.Unmarshal([]byte(doc), &m); err != nil {
		return nil, &CallError{fmt.Sprintf("Could not read the Ross Connect result: %v (%s)", err, snippet(doc, 200))}
	}
	res := &MethodResult{
		Name:   m.Name,
		Params: map[string]string{},
		Tables: map[string][]map[string]string{},
	}
	for _, p := range m.Parameters {
		res.Params[strings.TrimSpace(p.Name)] = strings.TrimSpace(p.Value)
	}
	for _, t := range m.Tables {
		rows := make([]map[string]string, 0, len(t.Rows))
		for _, r := range t.Rows {
			row := map[string]string{}
			for _, f := range r.Fields {
				row[f.XMLName.Local] = strings.TrimSpace(f.Value)
			}
			rows = append(rows, row)
		}
		res.Tables[t.Name] = rows
	}
	return res, nil
}

func atoi(s string) int {
	n, err := strconv.Atoi(strings.TrimSpace(s))
	if err != nil {
		f, ferr := strconv.ParseFloat(strings.TrimSpace(s), 64)
		if ferr != nil {
			return 0
		}
		return int(f)
	}
	return n
}

func atof(s string) float64 {
	f, err := strconv.ParseFloat(strings.TrimSpace(s), 64)
	if err != nil {
		return 0
	}
	return f
}

// MapApplyPromotions turns a parsed <method> into the UI result
// (promotions, messages, summary, outcome).
func MapApplyPromotions(m *MethodResult, out *models.ApplyPromotionsResult) {
	out.ErrorOccurred = m.Params["ERROR_OCCURRED"]

	rows, hasResults := m.Tables[TableApplyResults]
	out.Promotions = make([]models.PromotionResultRow, 0, len(rows))
	out.Summary = models.PromotionSummary{ByStatus: map[string]int{}}
	for _, r := range rows {
		p := models.PromotionResultRow{
			CompanyCode:     r["COMPANY_CODE"],
			ProgramID:       r["TP_PROGRAM_ID"],
			PromotionCode:   r["TP_PROMOTION_CODE"],
			Description:     r["DESCRIPTION"],
			PromotionStatus: r["TP_PROMOTION_STATUS"],
			ApplyStatus:     strings.ToUpper(r["TP_APPLY_STATUS"]),
			ApplyStatusDesc: r["TP_APPLY_STATUS_DESC"],
			LinesQualified:  atoi(r["TP_LINES_QUALIFIED"]),
			LinesApplied:    atoi(r["TP_LINES_APPLIED"]),
			LinesFailed:     atoi(r["TP_LINES_FAILED"]),
		}
		out.Promotions = append(out.Promotions, p)
		out.Summary.Total++
		out.Summary.ByStatus[p.ApplyStatus]++
		out.Summary.LinesQualified += p.LinesQualified
		out.Summary.LinesApplied += p.LinesApplied
		out.Summary.LinesFailed += p.LinesFailed
	}

	lines := m.Tables[TableApplyLines]
	out.Lines = make([]models.PromotionLineRow, 0, len(lines))
	for _, r := range lines {
		out.Lines = append(out.Lines, models.PromotionLineRow{
			PromotionCode:       r["TP_PROMOTION_CODE"],
			Division:            r["DIVISION"],
			OrderNumber:         r["ORDER_NUMBER"],
			OrderLineNumber:     r["ORDER_LINE_NUMBER"],
			CustomerNumber:      r["CUSTOMER_NUMBER"],
			Warehouse:           r["WAREHOUSE"],
			PartCode:            r["PART_CODE"],
			PriceType:           r["PRICE_TYPE"],
			PriceDate:           r["PRICE_DATE"],
			OrderQuantity:       atof(r["ORDER_QUANTITY"]),
			UnitSales:           r["UNIT_SALES"],
			PriceQuantity:       atof(r["PRICE_QUANTITY"]),
			UnitPrice:           r["UNIT_PRICE"],
			SalesPrice:          atof(r["SALES_PRICE"]),
			LineValue:           atof(r["TP_LINE_VALUE"]),
			CurrentDiscount:     atof(r["TP_CURRENT_DISCOUNT"]),
			NewDiscount:         atof(r["LINE_DISCOUNT"]),
			LineDiscountPercent: atof(r["LINE_DISCOUNT_PERCENT"]),
			LineTax:             atof(r["LINE_TAX"]),
		})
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

	// Outcome. ERROR_OCCURRED 0 = INFO (confirmed). Non-zero: FATAL when the
	// service returned no results table (it could not run), otherwise WARN
	// (some promotions were not fully applied).
	switch {
	case out.ErrorOccurred == "0" || out.ErrorOccurred == "":
		out.Outcome = "info"
	case !hasResults:
		out.Outcome = "fatal"
	default:
		out.Outcome = "warn"
	}
	out.Message = summaryMessage(out)
}

// SummariseJobResult fills Summary, Outcome and Message of a result built
// from the job tables (same rules as a SOAP response). failed = the job
// ended with FAILED.
func SummariseJobResult(out *models.ApplyPromotionsResult, failed bool) {
	out.Summary = models.PromotionSummary{ByStatus: map[string]int{}}
	ok := true
	for _, p := range out.Promotions {
		out.Summary.Total++
		out.Summary.ByStatus[p.ApplyStatus]++
		out.Summary.LinesQualified += p.LinesQualified
		out.Summary.LinesApplied += p.LinesApplied
		out.Summary.LinesFailed += p.LinesFailed
		switch p.ApplyStatus {
		case "APPLIED", "SIMULATED", "DISABLED":
		default:
			ok = false
		}
	}
	switch {
	case failed && len(out.Promotions) == 0:
		out.Outcome = "fatal"
		out.ErrorOccurred = "1"
	case failed || !ok:
		out.Outcome = "warn"
		out.ErrorOccurred = "1"
	default:
		out.Outcome = "info"
		out.ErrorOccurred = "0"
	}
	out.Message = summaryMessage(out)
}

func summaryMessage(out *models.ApplyPromotionsResult) string {
	deactivate := strings.EqualFold(strings.TrimSpace(out.Request.Action), ActionDeactivate)
	mode := "Live run"
	if out.Simulate {
		mode = "Simulation"
	}
	if deactivate {
		mode = "Deactivation"
		if out.Simulate {
			mode = "Deactivation check"
		}
	}
	switch out.Outcome {
	case "fatal":
		// First message that is not the generic closing one explains the failure.
		for _, msg := range out.Messages {
			if msg.Number != "P_02973" && msg.Text != "" {
				return mode + " failed: " + msg.Text
			}
		}
		return mode + " failed. See messages."
	}
	if out.Summary.Total == 0 {
		return mode + " completed: no promotions matched the selection."
	}
	parts := []string{}
	statuses := []string{"APPLIED", "PARTIAL", "FAILED", "NOT_ACTIVE", "SKIPPED", "NO_RECORD", "SIMULATED"}
	labels := map[string]string{}
	if deactivate {
		statuses = []string{"DISABLED", "SIMULATED", "IN_USE", "INACTIVE", "SKIPPED", "FAILED"}
		labels = map[string]string{
			"DISABLED":  "deactivated",
			"SIMULATED": "can be deactivated",
			"IN_USE":    "in use (not deactivated)",
			"INACTIVE":  "already inactive",
			"SKIPPED":   "not found",
		}
	}
	for _, st := range statuses {
		if n := out.Summary.ByStatus[st]; n > 0 {
			label := labels[st]
			if label == "" {
				label = strings.ToLower(strings.ReplaceAll(st, "_", " "))
			}
			parts = append(parts, fmt.Sprintf("%d %s", n, label))
		}
	}
	lines := ""
	if deactivate {
		// no order lines for a deactivation
	} else if out.Simulate {
		lines = fmt.Sprintf(" — %d order line(s) qualify", out.Summary.LinesQualified)
	} else {
		lines = fmt.Sprintf(" — %d line(s) applied, %d failed", out.Summary.LinesApplied, out.Summary.LinesFailed)
	}
	prefix := mode + " completed"
	if out.Outcome == "warn" {
		prefix = mode + " completed with warnings"
	}
	return fmt.Sprintf("%s: %d promotion(s): %s%s.", prefix, out.Summary.Total, strings.Join(parts, ", "), lines)
}

// ---------------------------------------------------------------------------
// Service call
// ---------------------------------------------------------------------------

// ApplyPromotions calls RS_APPLY_PROMOTIONS and returns the mapped result.
// It never returns a Go error: call failures come back as Outcome "error".
func ApplyPromotions(ctx context.Context, cfg models.RossConnectConfig, req models.ApplyPromotionsRequest) *models.ApplyPromotionsResult {
	start := time.Now()
	out := &models.ApplyPromotionsResult{
		Simulate:   req.Simulate,
		Request:    req,
		StartedAt:  start.Format(time.RFC3339),
		Promotions: []models.PromotionResultRow{},
		Lines:      []models.PromotionLineRow{},
		Messages:   []models.RossMessage{},
		Summary:    models.PromotionSummary{ByStatus: map[string]int{}},
	}
	fail := func(err error) *models.ApplyPromotionsResult {
		out.Outcome = "error"
		out.Message = err.Error()
		out.DurationMs = time.Since(start).Milliseconds()
		return out
	}

	envelope := BuildEnvelope(cfg, BuildApplyPromotionsMethod(cfg, req))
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
	MapApplyPromotions(m, out)
	out.DurationMs = time.Since(start).Milliseconds()
	return out
}
