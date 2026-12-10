package rossconnect

import (
	"context"
	"encoding/xml"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"dc-loader-wails/backend/models"
)

func testConfig(url string) models.RossConnectConfig {
	return models.RossConnectConfig{
		EndpointURL:    url,
		Host:           "ross-host",
		Port:           "9314",
		Username:       "svc_user",
		Password:       "p&ss<word>",
		Application:    "dev_ft",
		TimeoutSeconds: 10,
	}
}

func wrapResult(method string) string {
	return `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>` +
		`<ExecuteXMLResponse xmlns="http://rossinc.com/webservices/"><ExecuteXMLResult>` + cdata(method) +
		`</ExecuteXMLResult></ExecuteXMLResponse></soap:Body></soap:Envelope>`
}

func TestParseCapturedSimulateResponse(t *testing.T) {
	body, err := os.ReadFile("testdata/apply_promotions_simulate_response.xml")
	if err != nil {
		t.Fatal(err)
	}
	doc, err := ExtractResult(string(body))
	if err != nil {
		t.Fatalf("ExtractResult: %v", err)
	}
	m, err := ParseMethod(doc)
	if err != nil {
		t.Fatalf("ParseMethod: %v", err)
	}
	out := &models.ApplyPromotionsResult{Simulate: true}
	MapApplyPromotions(m, out)

	if out.Outcome != "info" || out.ErrorOccurred != "0" {
		t.Errorf("outcome = %q / %q, want info / 0", out.Outcome, out.ErrorOccurred)
	}
	if len(out.Promotions) != 1 {
		t.Fatalf("promotions = %d, want 1", len(out.Promotions))
	}
	p := out.Promotions[0]
	if p.PromotionCode != "350782922" || p.ProgramID != "UNSELLALLO" || p.ApplyStatus != "SIMULATED" ||
		p.LinesQualified != 9 || p.LinesApplied != 0 || p.LinesFailed != 0 {
		t.Errorf("unexpected row: %+v", p)
	}
	if len(out.Messages) != 3 {
		t.Fatalf("messages = %d, want 3", len(out.Messages))
	}
	if out.Messages[0].Number != "" || out.Messages[0].Text != "Processing promotion 350782922" {
		t.Errorf("message 1 = %+v (blank CDATA number should trim to empty)", out.Messages[0])
	}
	if out.Messages[2].Number != "P_02761" || out.Messages[2].Sequence != 7 || out.Messages[2].SortOrder != 3 {
		t.Errorf("message 3 = %+v", out.Messages[2])
	}
	if out.Summary.ByStatus["SIMULATED"] != 1 || out.Summary.LinesQualified != 9 {
		t.Errorf("summary = %+v", out.Summary)
	}
	if !strings.Contains(out.Message, "9 order line(s) qualify") {
		t.Errorf("message = %q", out.Message)
	}
}

func TestBuildRequestMatchesWorkingFormat(t *testing.T) {
	cfg := testConfig("http://x")
	req := models.ApplyPromotionsRequest{CompanyCode: "2", PromotionFrom: "350782922", PromotionTo: "350782922", Simulate: true}
	env := BuildEnvelope(cfg, BuildApplyPromotionsMethod(cfg, req))

	// Envelope must be well-formed and carry the method document as text.
	var parsed struct {
		Body struct {
			Exec struct {
				Host      string `xml:"host"`
				Password  string `xml:"password"`
				MethodXML string `xml:"methodXML"`
			} `xml:"ExecuteXML"`
		} `xml:"Body"`
	}
	if err := xml.Unmarshal([]byte(env), &parsed); err != nil {
		t.Fatalf("envelope not well-formed: %v", err)
	}
	if parsed.Body.Exec.Password != "p&ss<word>" || parsed.Body.Exec.Host != "ross-host" {
		t.Errorf("credentials not escaped/round-tripped: %+v", parsed.Body.Exec)
	}
	m, err := ParseMethod(parsed.Body.Exec.MethodXML)
	if err != nil {
		t.Fatalf("method xml: %v", err)
	}
	if m.Name != ServiceApplyPromotions {
		t.Errorf("method name = %q", m.Name)
	}
	for _, p := range []string{"ERROR_OCCURRED", "XML_TAGS", "ROW_SELECT_COUNT"} {
		if _, ok := m.Params[p]; !ok {
			t.Errorf("missing parameter %s", p)
		}
	}
	row := m.Tables[TableApplyRequest][0]
	if row["COMPANY_CODE"] != "2" || row["TP_PROMOTION_FROM"] != "350782922" || row["TP_SIMULATE"] != "Y" || row["TP_PROGRAM_FROM"] != "" {
		t.Errorf("request row = %v", row)
	}
	if !strings.Contains(env, `xmlns="`+DefaultMethodNamespace+`"`) || !strings.Contains(env, "<database>DEFAULT</database>") {
		t.Error("namespace/database defaults not applied")
	}

	masked := MaskPassword(env, cfg.Password)
	if strings.Contains(masked, "p&amp;ss&lt;word&gt;") || !strings.Contains(masked, maskedPassword) {
		t.Error("password not masked")
	}
}

func TestApplyPromotionsEndToEnd(t *testing.T) {
	fixture, _ := os.ReadFile("testdata/apply_promotions_simulate_response.xml")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("SOAPAction") != `"`+DefaultSoapAction+`"` {
			t.Errorf("SOAPAction = %q", r.Header.Get("SOAPAction"))
		}
		if !strings.HasPrefix(r.Header.Get("Content-Type"), "text/xml") {
			t.Errorf("Content-Type = %q", r.Header.Get("Content-Type"))
		}
		b, _ := io.ReadAll(r.Body)
		if !strings.Contains(string(b), "RS_APPLY_PROMOTIONS") {
			t.Error("request does not name the service")
		}
		w.Write(fixture)
	}))
	defer srv.Close()

	out := ApplyPromotions(context.Background(), testConfig(srv.URL),
		models.ApplyPromotionsRequest{CompanyCode: "2", PromotionFrom: "350782922", PromotionTo: "350782922", Simulate: true})
	if out.Outcome != "info" || len(out.Promotions) != 1 {
		t.Fatalf("outcome %q, %d promotions, msg %q", out.Outcome, len(out.Promotions), out.Message)
	}
	if strings.Contains(out.RawRequest, "p&amp;ss") {
		t.Error("raw request exposes the password")
	}
}

func TestFatalWithoutResultsTable(t *testing.T) {
	method := `<method name="RS_APPLY_PROMOTIONS"><parameters><parameter><name>ERROR_OCCURRED</name><value>2</value></parameter></parameters>` +
		`<tables><table name="RS_SYS_MESSAGES"><data>` +
		`<row number="1"><RS_MESSAGE_NUMBER>P_00139</RS_MESSAGE_NUMBER><RS_MESSAGE_TEXT>Company ZZ not found</RS_MESSAGE_TEXT><RS_SORT_ORDER>1</RS_SORT_ORDER></row>` +
		`<row number="2"><RS_MESSAGE_NUMBER>P_02973</RS_MESSAGE_NUMBER><RS_MESSAGE_TEXT>Failed</RS_MESSAGE_TEXT><RS_SORT_ORDER>2</RS_SORT_ORDER></row>` +
		`</data></table></tables></method>`
	doc, err := ExtractResult(wrapResult(method))
	if err != nil {
		t.Fatal(err)
	}
	m, _ := ParseMethod(doc)
	out := &models.ApplyPromotionsResult{}
	MapApplyPromotions(m, out)
	if out.Outcome != "fatal" || !strings.Contains(out.Message, "Company ZZ not found") {
		t.Errorf("outcome %q, message %q", out.Outcome, out.Message)
	}
}

func TestWarnWithResults(t *testing.T) {
	method := `<method name="RS_APPLY_PROMOTIONS"><parameters><parameter><name>ERROR_OCCURRED</name><value>1</value></parameter></parameters>` +
		`<tables><table name="TP_APPLY_PROMOTIONS_VT"><data><row number="1"><TP_PROMOTION_CODE>A</TP_PROMOTION_CODE>` +
		`<TP_APPLY_STATUS>FAILED</TP_APPLY_STATUS><TP_LINES_QUALIFIED>9</TP_LINES_QUALIFIED><TP_LINES_FAILED>9</TP_LINES_FAILED></row></data></table></tables></method>`
	doc, _ := ExtractResult(wrapResult(method))
	m, _ := ParseMethod(doc)
	out := &models.ApplyPromotionsResult{}
	MapApplyPromotions(m, out)
	if out.Outcome != "warn" || out.Summary.LinesFailed != 9 {
		t.Errorf("outcome %q summary %+v", out.Outcome, out.Summary)
	}
}

func TestSoapFaultAndPlainTextErrors(t *testing.T) {
	fault := `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><soap:Fault>` +
		`<faultcode>soap:Server</faultcode><faultstring>Login failed for svc_user</faultstring></soap:Fault></soap:Body></soap:Envelope>`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
		w.Write([]byte(fault))
	}))
	defer srv.Close()
	out := ApplyPromotions(context.Background(), testConfig(srv.URL), models.ApplyPromotionsRequest{CompanyCode: "2", Simulate: true})
	if out.Outcome != "error" || !strings.Contains(out.Message, "Login failed") {
		t.Errorf("fault: outcome %q message %q", out.Outcome, out.Message)
	}

	if _, err := ParseMethod("Procedure RS_APPLY_PROMOTIONS not found"); err == nil ||
		!strings.Contains(err.Error(), "not found") {
		t.Errorf("plain text error not surfaced: %v", err)
	}

	out = ApplyPromotions(context.Background(), models.RossConnectConfig{}, models.ApplyPromotionsRequest{})
	if out.Outcome != "error" || !strings.Contains(out.Message, "not configured") {
		t.Errorf("missing endpoint: %q", out.Message)
	}
}

func TestLineDetails(t *testing.T) {
	method := `<method name="RS_APPLY_PROMOTIONS"><parameters><parameter><name>ERROR_OCCURRED</name><value>0</value></parameter></parameters><tables>` +
		`<table name="TP_APPLY_PROMOTIONS_VT"><data><row number="1"><TP_PROMOTION_CODE>TEST2</TP_PROMOTION_CODE><TP_APPLY_STATUS>SIMULATED</TP_APPLY_STATUS>` +
		`<TP_LINES_QUALIFIED>2</TP_LINES_QUALIFIED></row></data></table>` +
		`<table name="TP_APPLY_PROMO_LINES_VT"><data>` +
		`<row number="1"><TP_PROMOTION_CODE>TEST2</TP_PROMOTION_CODE><ORDER_NUMBER>100000001</ORDER_NUMBER><ORDER_LINE_NUMBER>1</ORDER_LINE_NUMBER>` +
		`<PART_CODE>P1</PART_CODE><PRICE_TYPE>6</PRICE_TYPE><ORDER_QUANTITY>20.000</ORDER_QUANTITY><SALES_PRICE>100.0000</SALES_PRICE>` +
		`<TP_LINE_VALUE>2000.00</TP_LINE_VALUE><TP_CURRENT_DISCOUNT>0.00</TP_CURRENT_DISCOUNT><LINE_DISCOUNT>34.00</LINE_DISCOUNT></row>` +
		`<row number="2"><TP_PROMOTION_CODE>TEST2</TP_PROMOTION_CODE><ORDER_NUMBER>100000001</ORDER_NUMBER><ORDER_LINE_NUMBER>2</ORDER_LINE_NUMBER>` +
		`<LINE_DISCOUNT> </LINE_DISCOUNT></row>` +
		`</data></table></tables></method>`
	doc, _ := ExtractResult(wrapResult(method))
	m, err := ParseMethod(doc)
	if err != nil {
		t.Fatal(err)
	}
	out := &models.ApplyPromotionsResult{}
	MapApplyPromotions(m, out)
	if len(out.Lines) != 2 {
		t.Fatalf("lines = %d", len(out.Lines))
	}
	l := out.Lines[0]
	if l.OrderNumber != "100000001" || l.PriceType != "6" || l.NewDiscount != 34 || l.LineValue != 2000 || l.OrderQuantity != 20 {
		t.Errorf("line %+v", l)
	}
	if out.Lines[1].NewDiscount != 0 {
		t.Errorf("blank discount should be 0, got %v", out.Lines[1].NewDiscount)
	}
}

func TestDeactivateRequestAndSummary(t *testing.T) {
	cfg := testConfig("http://x")
	apply := BuildApplyPromotionsMethod(cfg, models.ApplyPromotionsRequest{CompanyCode: "2", PromotionFrom: "TEST2", PromotionTo: "TEST2"})
	if strings.Contains(apply, "TP_ACTION") {
		t.Errorf("apply request must not send TP_ACTION: %s", apply)
	}
	deact := BuildApplyPromotionsMethod(cfg, models.ApplyPromotionsRequest{CompanyCode: "2", PromotionFrom: "TEST2", PromotionTo: "TEST2", Action: "deactivate"})
	if !strings.Contains(deact, "<TP_ACTION>DEACTIVATE</TP_ACTION>") {
		t.Errorf("deactivate request missing TP_ACTION: %s", deact)
	}

	method := `<method name="RS_APPLY_PROMOTIONS"><parameters><parameter><name>ERROR_OCCURRED</name><value>1</value></parameter></parameters><tables>` +
		`<table name="TP_APPLY_PROMOTIONS_VT"><data>` +
		`<row number="1"><TP_PROMOTION_CODE>TEST2</TP_PROMOTION_CODE><TP_APPLY_STATUS>DISABLED</TP_APPLY_STATUS></row>` +
		`<row number="2"><TP_PROMOTION_CODE>TEST3</TP_PROMOTION_CODE><TP_APPLY_STATUS>IN_USE</TP_APPLY_STATUS></row>` +
		`</data></table></tables></method>`
	doc, _ := ExtractResult(wrapResult(method))
	m, _ := ParseMethod(doc)
	out := &models.ApplyPromotionsResult{Request: models.ApplyPromotionsRequest{Action: ActionDeactivate}}
	MapApplyPromotions(m, out)
	if out.Outcome != "warn" {
		t.Errorf("outcome %q", out.Outcome)
	}
	if !strings.HasPrefix(out.Message, "Deactivation completed with warnings") ||
		!strings.Contains(out.Message, "1 deactivated") || !strings.Contains(out.Message, "1 in use (not deactivated)") {
		t.Errorf("message %q", out.Message)
	}
}

func TestJobIDAndJobSummary(t *testing.T) {
	cfg := models.RossConnectConfig{}
	m := BuildApplyPromotionsMethod(cfg, models.ApplyPromotionsRequest{CompanyCode: "01", JobID: "J2612101200001a2b"})
	if !strings.Contains(m, "<TP_JOB_ID>J2612101200001a2b</TP_JOB_ID>") {
		t.Fatalf("job id not sent: %s", m)
	}
	if strings.Contains(BuildApplyPromotionsMethod(cfg, models.ApplyPromotionsRequest{CompanyCode: "01"}), "TP_JOB_ID") {
		t.Fatal("TP_JOB_ID must not be sent without a job")
	}
	out := &models.ApplyPromotionsResult{Promotions: []models.PromotionResultRow{
		{PromotionCode: "A", ApplyStatus: "APPLIED", LinesQualified: 3, LinesApplied: 3},
		{PromotionCode: "B", ApplyStatus: "PARTIAL", LinesQualified: 2, LinesApplied: 1, LinesFailed: 1},
	}}
	SummariseJobResult(out, false)
	if out.Outcome != "warn" || out.Summary.Total != 2 || out.Summary.LinesApplied != 4 || out.Message == "" {
		t.Fatalf("unexpected summary: %+v", out)
	}
	empty := &models.ApplyPromotionsResult{}
	SummariseJobResult(empty, true)
	if empty.Outcome != "fatal" {
		t.Fatalf("failed job without results must be fatal, got %s", empty.Outcome)
	}
}
