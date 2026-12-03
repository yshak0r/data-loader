package database

import (
	"reflect"
	"testing"
)

func TestExtractCreatedTables(t *testing.T) {
	tests := []struct {
		name   string
		script string
		want   []string
	}{
		{
			name:   "empty script",
			script: "   \n  -- only comments\n  /* block */ ",
			want:   nil,
		},
		{
			name:   "inventory default DDL",
			script: dcLoadsTableDDL,
			want:   []string{"[FIN].[KAS_DC_LOADS]"},
		},
		{
			name: "sales orders multiple tables with comments and temp table",
			script: `
				/* CREATE TABLE [FIN].[SHOULD_BE_IGNORED] (ID INT) */
				-- CREATE TABLE [FIN].[ALSO_IGNORED] (ID INT)
				CREATE TABLE [FIN].[KAS_SO_LOADS] (
					[ID] INT NOT NULL
				);
				CREATE TABLE FIN.KAS_SO_EXPORT_LOADS(
					[ID] INT NOT NULL
				);
				CREATE TABLE #TEMP_STAGE (ID INT);
				CREATE TABLE MyUnqualifiedTable (ID INT);
				CREATE TABLE [FIN].[KAS_SO_LOADS] (ID INT);
			`,
			want: []string{
				"[FIN].[KAS_SO_LOADS]",
				"[FIN].[KAS_SO_EXPORT_LOADS]",
				"[MyUnqualifiedTable]",
			},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := ExtractCreatedTables(tt.script)
			if !reflect.DeepEqual(got, tt.want) {
				t.Errorf("ExtractCreatedTables() = %v, want %v", got, tt.want)
			}
		})
	}
}
