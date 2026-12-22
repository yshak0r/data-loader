package rossconnect

import (
	"context"
	"encoding/xml"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"dc-loader-wails/backend/models"
)

func TestBuildIncrInventoryV2Method(t *testing.T) {
	cfg := testConfig("http://x")
	req := models.InventoryAdjustmentRequest{
		Direction: models.InventoryDirectionIncrease,
		Control: models.InventoryAdjustmentControl{
			CompanyCode:  "1",
			MovementCode: "ADJ_IN",
			MovementDate: "2026-12-22",
		},
		Lines: []models.InventoryAdjustmentLine{
			{
				Warehouse:    "W1",
				PartCode:     "PART-100",
				IcStatusCode: "QOH",
				Uom1:         "EA",
				Quantity1:    "10",
				CreditCode:   "SHOULD_BE_OMITTED_FOR_UD",
			},
		},
		Chars: []models.InventoryAdjustmentChar{
			{
				SequenceLinkNumber: "1",
				CharacteristicCode: "COLOR",
				CharacteristicText: "BLUE",
			},
		},
	}

	methodXML, service, err := BuildInventoryAdjustmentV2Method(cfg, req)
	if err != nil {
		t.Fatalf("BuildInventoryAdjustmentV2Method: %v", err)
	}
	if service != ServiceIncrInventoryV2 {
		t.Fatalf("service = %q, want %s", service, ServiceIncrInventoryV2)
	}

	m, err := ParseMethod(methodXML)
	if err != nil {
		t.Fatalf("ParseMethod: %v", err)
	}
	if m.Name != ServiceIncrInventoryV2 {
		t.Errorf("method name = %q", m.Name)
	}
	ctrl := m.Tables[TableIncrControlV2][0]
	if ctrl["COMPANY_CODE"] != "1" || ctrl["MOVEMENT_CODE"] != "ADJ_IN" {
		t.Errorf("ctrl = %+v", ctrl)
	}
	line := m.Tables[TableIncrLines][0]
	if line["SEQUENCE_LINK_NUMBER"] != "1" || line["PART_CODE"] != "PART-100" || line["QUANTITY_1"] != "10" {
		t.Errorf("line = %+v", line)
	}
	if line["IC_LOT_NUMBER"] != "#" {
		t.Errorf("IC_LOT_NUMBER = %q, want # when blank on increase", line["IC_LOT_NUMBER"])
	}
	if _, hasCredit := line["CREDIT_CODE"]; hasCredit {
		t.Errorf("CREDIT_CODE must be omitted for user-defined increase movements")
	}
	if len(m.Tables[TableIncrChars]) != 1 || m.Tables[TableIncrChars][0]["CHARACTERISTIC_CODE"] != "COLOR" {
		t.Errorf("chars = %+v", m.Tables[TableIncrChars])
	}
}

func TestBuildDecrInventoryV2OmitsDebitForUserDefinedMovement(t *testing.T) {
	cfg := testConfig("http://x")
	req := models.InventoryAdjustmentRequest{
		Direction: models.InventoryDirectionDecrease,
		Control: models.InventoryAdjustmentControl{
			CompanyCode:  "1",
			MovementCode: "ADJ_OUT",
		},
		Lines: []models.InventoryAdjustmentLine{
			{
				Warehouse:    "W1",
				PartCode:     "PART-100",
				IcStatusCode: "QOH",
				Uom1:         "EA",
				Quantity1:    "5",
				DebitCode:    "DR01",
			},
		},
	}

	methodXML, service, err := BuildInventoryAdjustmentV2Method(cfg, req)
	if err != nil {
		t.Fatalf("BuildInventoryAdjustmentV2Method: %v", err)
	}
	if service != ServiceDecrInventoryV2 {
		t.Fatalf("service = %q, want %s", service, ServiceDecrInventoryV2)
	}
	m, err := ParseMethod(methodXML)
	if err != nil {
		t.Fatalf("ParseMethod: %v", err)
	}
	line := m.Tables[TableDecrLines][0]
	if _, hasDebit := line["DEBIT_CODE"]; hasDebit {
		t.Errorf("DEBIT_CODE must be omitted for user-defined decrease movements")
	}
}

func TestValidateInventoryAdjustmentRejectsQCOnDecrease(t *testing.T) {
	req := models.InventoryAdjustmentRequest{
		Direction: models.InventoryDirectionDecrease,
		Control:   models.InventoryAdjustmentControl{CompanyCode: "1", MovementCode: "SUBQTY"},
		Lines: []models.InventoryAdjustmentLine{
			{Warehouse: "W1", PartCode: "P1", IcStatusCode: "QC", Uom1: "EA", Quantity1: "1"},
		},
	}
	if err := ValidateInventoryAdjustmentRequest(req); err == nil {
		t.Fatal("expected QC decrease validation error")
	}
}

func TestExecuteInventoryAdjustmentV2RoundTrip(t *testing.T) {
	var seenMethod string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var env struct {
			Body struct {
				Exec struct {
					MethodXML string `xml:"methodXML"`
				} `xml:"ExecuteXML"`
			} `xml:"Body"`
		}
		_ = xml.Unmarshal(body, &env)
		seenMethod = env.Body.Exec.MethodXML

		resp := `<method name="RS_INCR_INVENTORY_V2">` +
			`<parameters><parameter><name>ERROR_OCCURRED</name><value>0</value></parameter></parameters>` +
			`<tables>` +
			`<table name="RS_INCR_INVENTORY_CONTROL_V2"><data><row number="1"><COMPANY_CODE>1</COMPANY_CODE><MOVEMENT_CODE>ADJ_IN</MOVEMENT_CODE><TRANS_NUMBER>TX-9001</TRANS_NUMBER></row></data></table>` +
			`<table name="RS_INCREASE_INVENTORY_LINES"><data><row number="1"><SEQUENCE_LINK_NUMBER>1</SEQUENCE_LINK_NUMBER><LINE_NUMBER>1</LINE_NUMBER><WAREHOUSE>W1</WAREHOUSE><PART_CODE>PART-100</PART_CODE><IC_STATUS_CODE>QOH</IC_STATUS_CODE><UOM_1>EA</UOM_1><QUANTITY_1>10</QUANTITY_1></row></data></table>` +
			`<table name="RS_SYS_MESSAGES"><data><row number="1"><RS_MESSAGE_NUMBER>P_02761</RS_MESSAGE_NUMBER><RS_MESSAGE_TEXT>Completed successfully</RS_MESSAGE_TEXT><RS_MESSAGE_SEVERITY>0</RS_MESSAGE_SEVERITY><RS_SEQUENCE>0</RS_SEQUENCE><RS_SORT_ORDER>1</RS_SORT_ORDER></row></data></table>` +
			`</tables></method>`
		_, _ = w.Write([]byte(wrapResult(resp)))
	}))
	defer srv.Close()

	res := ExecuteInventoryAdjustmentV2(context.Background(), testConfig(srv.URL), models.InventoryAdjustmentRequest{
		Direction: models.InventoryDirectionIncrease,
		Control:   models.InventoryAdjustmentControl{CompanyCode: "1", MovementCode: "ADJ_IN"},
		Lines: []models.InventoryAdjustmentLine{
			{Warehouse: "W1", PartCode: "PART-100", IcStatusCode: "QOH", Uom1: "EA", Quantity1: "10"},
		},
	})

	if !strings.Contains(seenMethod, `name="RS_INCR_INVENTORY_V2"`) {
		t.Errorf("unexpected method XML: %s", seenMethod)
	}
	if res.Outcome != "info" || res.Control == nil || res.Control.TransNumber != "TX-9001" {
		t.Fatalf("unexpected result: %+v", res)
	}
	if !strings.Contains(res.Message, "TX-9001") {
		t.Errorf("message = %q", res.Message)
	}
}
