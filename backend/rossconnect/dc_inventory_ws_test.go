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

func TestBuildDcInventoryWsMethod(t *testing.T) {
	cfg := testConfig("http://x")
	row := models.DcInventoryWsRow{
		CompanyCode:       "2",
		Division:          "1",
		Warehouse:         "12",
		MovementCode:      "1uadj",
		PartCode:          "P100878",
		IcLotNumber:       "",
		DcLicensePlateID:  "",
		BinLocation:       "08FULL",
		ManufacturingDate: "22-dec-2026",
		Uom1:              "ea",
		Quantity1:         "10",
	}

	methodXML, service, err := BuildDcInventoryWsMethod(cfg, models.InventoryDirectionIncrease, row)
	if err != nil {
		t.Fatalf("BuildDcInventoryWsMethod: %v", err)
	}
	if service != ServiceDcIncrInventory {
		t.Fatalf("service = %q, want %s", service, ServiceDcIncrInventory)
	}

	m, err := ParseMethod(methodXML)
	if err != nil {
		t.Fatalf("ParseMethod: %v", err)
	}
	if m.Name != ServiceDcIncrInventory {
		t.Errorf("method name = %q", m.Name)
	}
	got := m.Tables[ServiceDcIncrInventory][0]
	if got["WAREHOUSE"] != "12" || got["MOVEMENT_CODE"] != "1UADJ" || got["MANUFACTURING_DATE"] != "22-DEC-2026" {
		t.Errorf("row = %+v", got)
	}
	if got["IC_LOT_NUMBER"] != "" || got["DC_LICENSE_PLATE_ID"] != "" {
		t.Errorf("blank lot/lpn should stay blank, got %+v", got)
	}
}

func TestExecuteDcInventoryWsRowRoundTrip(t *testing.T) {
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

		resp := `<method name="RSI_RS_DC_INCREASE_INVENTORY">` +
			`<parameters><parameter><name>ERROR_OCCURRED</name><value>0</value></parameter></parameters>` +
			`<tables>` +
			`<table name="RSI_RS_DC_INCREASE_INVENTORY"><data><row number="1">` +
			`<COMPANY_CODE>2</COMPANY_CODE><WAREHOUSE>12</WAREHOUSE><MOVEMENT_CODE>1UADJ</MOVEMENT_CODE>` +
			`<PART_CODE>P100878</PART_CODE><IC_LOT_NUMBER>AUTO001</IC_LOT_NUMBER><DC_LICENSE_PLATE_ID>000361440010000795</DC_LICENSE_PLATE_ID>` +
			`<BIN_LOCATION>08FULL</BIN_LOCATION><UOM_1>EA</UOM_1><QUANTITY_1>10</QUANTITY_1>` +
			`</row></data></table>` +
			`<table name="RS_SYS_MESSAGES"><data><row number="1"><RS_MESSAGE_NUMBER>P_22749</RS_MESSAGE_NUMBER><RS_MESSAGE_TEXT>Creating LPN 000361440010000795</RS_MESSAGE_TEXT><RS_MESSAGE_SEVERITY>0</RS_MESSAGE_SEVERITY><RS_SEQUENCE>0</RS_SEQUENCE><RS_SORT_ORDER>1</RS_SORT_ORDER></row></data></table>` +
			`</tables></method>`
		_, _ = w.Write([]byte(wrapResult(resp)))
	}))
	defer srv.Close()

	res := ExecuteDcInventoryWsRow(context.Background(), testConfig(srv.URL), models.InventoryDirectionIncrease, 0, models.DcInventoryWsRow{
		Warehouse:    "12",
		MovementCode: "1UADJ",
		PartCode:     "P100878",
		Uom1:         "EA",
		Quantity1:    "10",
	})

	if !strings.Contains(seenMethod, `name="RSI_RS_DC_INCREASE_INVENTORY"`) {
		t.Errorf("unexpected method XML: %s", seenMethod)
	}
	if res.Outcome != "info" || res.ReturnedRow == nil {
		t.Fatalf("unexpected result: %+v", res)
	}
	if res.ReturnedRow.DcLicensePlateID != "000361440010000795" || res.ReturnedRow.IcLotNumber != "AUTO001" {
		t.Errorf("returnedRow = %+v", res.ReturnedRow)
	}
	if !strings.Contains(res.Message, "000361440010000795") {
		t.Errorf("message = %q", res.Message)
	}
}

func TestMapDcInventoryWsResponseDetectsFailureMessageCodes(t *testing.T) {
	m := &MethodResult{
		Name:   ServiceDcIncrInventory,
		Params: map[string]string{"ERROR_OCCURRED": "0"},
		Tables: map[string][]map[string]string{
			TableMessages: {
				{
					"RS_MESSAGE_NUMBER":   "P_22917",
					"RS_MESSAGE_TEXT":     "No Update",
					"RS_MESSAGE_SEVERITY": "0",
					"RS_SORT_ORDER":       "1",
				},
			},
		},
	}
	var out models.DcInventoryWsRowResult
	MapDcInventoryWsResponse(m, ServiceDcIncrInventory, &out)
	if out.Outcome != "fatal" {
		t.Errorf("outcome = %q, want fatal when P_22917 is returned", out.Outcome)
	}
}
