package database

import (
	"context"
	"strings"

	"dc-loader-wails/backend/models"
)

// ListPromotions reads TP_PROMOTIONS for the promotion picker (read-only).
// search matches program, promotion code or description; blank = all.
func (m *Manager) ListPromotions(ctx context.Context, companyCode string, search string, limit int) ([]models.PromotionListItem, error) {
	db, _, err := m.GetDB()
	if err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 2000 {
		limit = 500
	}
	search = strings.TrimSpace(search)

	query := `
		SELECT TOP (@p3)
			LTRIM(RTRIM(ISNULL(TP_PROGRAM_ID, ''))),
			LTRIM(RTRIM(ISNULL(TP_PROMOTION_CODE, ''))),
			LTRIM(RTRIM(ISNULL(DESCRIPTION, ''))),
			CAST(ISNULL(TP_PROMOTION_STATUS, '') AS VARCHAR(10)),
			ISNULL(CONVERT(VARCHAR(10), TP_EFFECTIVE_START_DATE, 23), ''),
			ISNULL(CONVERT(VARCHAR(10), TP_EFFECTIVE_END_DATE, 23), '')
		FROM [FIN].[TP_PROMOTIONS]
		WHERE COMPANY_CODE = @p1
		  AND (@p2 = ''
		       OR TP_PROGRAM_ID LIKE '%' + @p2 + '%'
		       OR TP_PROMOTION_CODE LIKE '%' + @p2 + '%'
		       OR DESCRIPTION LIKE '%' + @p2 + '%')
		ORDER BY TP_PROGRAM_ID, TP_PROMOTION_CODE;`

	rows, err := db.QueryContext(ctx, query, strings.TrimSpace(companyCode), search, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	items := []models.PromotionListItem{}
	for rows.Next() {
		var it models.PromotionListItem
		if err := rows.Scan(&it.ProgramID, &it.PromotionCode, &it.Description, &it.Status, &it.EffectiveStart, &it.EffectiveEnd); err != nil {
			return nil, err
		}
		items = append(items, it)
	}
	return items, rows.Err()
}
