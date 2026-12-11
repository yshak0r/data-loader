package database

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"time"

	"dc-loader-wails/backend/models"
)

// Reads use NOLOCK: Ross Connect runs the whole service call in one
// database transaction, so the per-promotion COMMITs of the DML only
// become committed when the call ends. Dirty reads let the progress show
// while it runs; the final read happens after the call has returned.
//
// Background Apply Promotions jobs. RS_APPLY_PROMOTIONS writes the
// KAS_TP_PROMO_JOB* tables (created by tp_apply_promotions_patch.dml) and
// commits after every promotion; the tool only reads them, apart from the
// cancel flag and marking a dead job as abandoned.

const jobColumns = `
	LTRIM(RTRIM(ISNULL(TP_JOB_ID, ''))),
	LTRIM(RTRIM(ISNULL(COMPANY_CODE, ''))),
	LTRIM(RTRIM(ISNULL(TP_ACTION, ''))),
	LTRIM(RTRIM(ISNULL(TP_SIMULATE, ''))),
	LTRIM(RTRIM(ISNULL(TP_JOB_STATUS, ''))),
	LTRIM(RTRIM(ISNULL(TP_CANCEL_REQUESTED, ''))),
	CAST(ISNULL(TP_PROMOS_TOTAL, 0) AS INT),
	CAST(ISNULL(TP_PROMOS_DONE, 0) AS INT),
	LTRIM(RTRIM(ISNULL(TP_CURRENT_PROMOTION, ''))),
	LTRIM(RTRIM(ISNULL(TP_JOB_MESSAGE, ''))),
	ISNULL(CONVERT(VARCHAR(19), TP_JOB_STARTED, 120), ''),
	ISNULL(CONVERT(VARCHAR(19), TP_JOB_UPDATED, 120), ''),
	ISNULL(CONVERT(VARCHAR(19), TP_JOB_ENDED, 120), ''),
	ISNULL(DATEDIFF(SECOND, TP_JOB_UPDATED, GETDATE()), 0)`

func scanJob(row interface{ Scan(...any) error }) (*models.PromotionJob, error) {
	j := &models.PromotionJob{Found: true}
	var sim, cancel string
	err := row.Scan(&j.JobID, &j.CompanyCode, &j.Action, &sim, &j.Status, &cancel,
		&j.PromosTotal, &j.PromosDone, &j.CurrentPromotion, &j.Message,
		&j.StartedAt, &j.UpdatedAt, &j.EndedAt, &j.SecondsSinceUpdate)
	if err != nil {
		return nil, err
	}
	j.Simulate = strings.EqualFold(sim, "Y")
	j.CancelRequested = strings.EqualFold(cancel, "Y")
	j.Status = strings.ToUpper(j.Status)
	return j, nil
}

// GetPromotionJob reads a job, its promotion results, the messages after
// msgAfter and (when includeLines) its order lines. A job the service has
// not registered yet comes back with Found=false.
func (m *Manager) GetPromotionJob(ctx context.Context, jobID string, msgAfter int, includeLines bool) (*models.PromotionJob, error) {
	db, _, err := m.GetDB()
	if err != nil {
		return nil, err
	}
	jobID = strings.TrimSpace(jobID)
	j, err := scanJob(db.QueryRowContext(ctx,
		`SELECT `+jobColumns+` FROM [FIN].[KAS_TP_PROMO_JOBS] WITH (NOLOCK) WHERE TP_JOB_ID = @p1`, jobID))
	if err == sql.ErrNoRows {
		return &models.PromotionJob{JobID: jobID, Found: false}, nil
	}
	if err != nil {
		return nil, err
	}

	res := &models.ApplyPromotionsResult{
		Simulate:   j.Simulate,
		Request:    models.ApplyPromotionsRequest{CompanyCode: j.CompanyCode, Simulate: j.Simulate, Action: j.Action, JobID: j.JobID},
		StartedAt:  j.StartedAt,
		Promotions: []models.PromotionResultRow{},
		Lines:      []models.PromotionLineRow{},
		Messages:   []models.RossMessage{},
	}
	j.Result = res

	rows, err := db.QueryContext(ctx, `
		SELECT
			LTRIM(RTRIM(ISNULL(COMPANY_CODE, ''))),
			LTRIM(RTRIM(ISNULL(TP_PROGRAM_ID, ''))),
			LTRIM(RTRIM(ISNULL(TP_PROMOTION_CODE, ''))),
			LTRIM(RTRIM(ISNULL(DESCRIPTION, ''))),
			LTRIM(RTRIM(CAST(ISNULL(TP_PROMOTION_STATUS, '') AS VARCHAR(10)))),
			UPPER(LTRIM(RTRIM(ISNULL(TP_APPLY_STATUS, '')))),
			LTRIM(RTRIM(ISNULL(TP_APPLY_STATUS_DESC, ''))),
			CAST(ISNULL(TP_LINES_QUALIFIED, 0) AS INT),
			CAST(ISNULL(TP_LINES_APPLIED, 0) AS INT),
			CAST(ISNULL(TP_LINES_FAILED, 0) AS INT)
		FROM [FIN].[KAS_TP_PROMO_JOB_RESULTS] WITH (NOLOCK)
		WHERE TP_JOB_ID = @p1
		ORDER BY TP_RESULT_NO`, jobID)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var p models.PromotionResultRow
		if err := rows.Scan(&p.CompanyCode, &p.ProgramID, &p.PromotionCode, &p.Description,
			&p.PromotionStatus, &p.ApplyStatus, &p.ApplyStatusDesc,
			&p.LinesQualified, &p.LinesApplied, &p.LinesFailed); err != nil {
			rows.Close()
			return nil, err
		}
		res.Promotions = append(res.Promotions, p)
	}
	rows.Close()

	rows, err = db.QueryContext(ctx, `
		SELECT
			CAST(TP_MESSAGE_NO AS INT),
			LTRIM(RTRIM(ISNULL(RS_MESSAGE_NUMBER, ''))),
			RTRIM(ISNULL(RS_MESSAGE_TEXT, '')),
			CAST(ISNULL(RS_MESSAGE_SEVERITY, 0) AS INT)
		FROM [FIN].[KAS_TP_PROMO_JOB_MESSAGES] WITH (NOLOCK)
		WHERE TP_JOB_ID = @p1 AND TP_MESSAGE_NO > @p2
		ORDER BY TP_MESSAGE_NO`, jobID, msgAfter)
	if err != nil {
		return nil, err
	}
	j.LastMessageNo = msgAfter
	for rows.Next() {
		var msg models.RossMessage
		var no int
		if err := rows.Scan(&no, &msg.Number, &msg.Text, &msg.Severity); err != nil {
			rows.Close()
			return nil, err
		}
		msg.Sequence, msg.SortOrder = no, no
		res.Messages = append(res.Messages, msg)
		j.LastMessageNo = no
	}
	rows.Close()

	if includeLines {
		rows, err = db.QueryContext(ctx, `
			SELECT
				LTRIM(RTRIM(ISNULL(TP_PROMOTION_CODE, ''))),
				LTRIM(RTRIM(ISNULL(DIVISION, ''))),
				LTRIM(RTRIM(ISNULL(ORDER_NUMBER, ''))),
				LTRIM(RTRIM(CAST(ISNULL(ORDER_LINE_NUMBER, '') AS VARCHAR(20)))),
				LTRIM(RTRIM(ISNULL(CUSTOMER_NUMBER, ''))),
				LTRIM(RTRIM(ISNULL(WAREHOUSE, ''))),
				LTRIM(RTRIM(ISNULL(PART_CODE, ''))),
				LTRIM(RTRIM(ISNULL(PRICE_TYPE, ''))),
				ISNULL(CONVERT(VARCHAR(10), PRICE_DATE, 23), ''),
				CAST(ISNULL(ORDER_QUANTITY, 0) AS FLOAT),
				LTRIM(RTRIM(ISNULL(UNIT_SALES, ''))),
				CAST(ISNULL(PRICE_QUANTITY, 0) AS FLOAT),
				LTRIM(RTRIM(ISNULL(UNIT_PRICE, ''))),
				CAST(ISNULL(SALES_PRICE, 0) AS FLOAT),
				CAST(ISNULL(TP_LINE_VALUE, 0) AS FLOAT),
				CAST(ISNULL(TP_CURRENT_DISCOUNT, 0) AS FLOAT),
				CAST(ISNULL(LINE_DISCOUNT, 0) AS FLOAT),
				CAST(ISNULL(LINE_DISCOUNT_PERCENT, 0) AS FLOAT),
				CAST(ISNULL(LINE_TAX, 0) AS FLOAT)
			FROM [FIN].[KAS_TP_PROMO_JOB_LINES] WITH (NOLOCK)
			WHERE TP_JOB_ID = @p1
			ORDER BY TP_PROMOTION_CODE, DIVISION, ORDER_NUMBER, ORDER_LINE_NUMBER`, jobID)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var l models.PromotionLineRow
			if err := rows.Scan(&l.PromotionCode, &l.Division, &l.OrderNumber, &l.OrderLineNumber,
				&l.CustomerNumber, &l.Warehouse, &l.PartCode, &l.PriceType, &l.PriceDate,
				&l.OrderQuantity, &l.UnitSales, &l.PriceQuantity, &l.UnitPrice, &l.SalesPrice,
				&l.LineValue, &l.CurrentDiscount, &l.NewDiscount, &l.LineDiscountPercent, &l.LineTax); err != nil {
				rows.Close()
				return nil, err
			}
			res.Lines = append(res.Lines, l)
		}
		rows.Close()
	}
	return j, nil
}

// GetLatestPromotionJob returns the newest job of a company (nil if none),
// used to re-attach to a run after the dialog or the tool was closed.
func (m *Manager) GetLatestPromotionJob(ctx context.Context, companyCode string) (*models.PromotionJob, error) {
	db, _, err := m.GetDB()
	if err != nil {
		return nil, err
	}
	j, err := scanJob(db.QueryRowContext(ctx,
		`SELECT TOP 1 `+jobColumns+` FROM [FIN].[KAS_TP_PROMO_JOBS] WITH (NOLOCK)
		 WHERE COMPANY_CODE = @p1 ORDER BY TP_JOB_STARTED DESC, TP_JOB_ID DESC`, strings.TrimSpace(companyCode)))
	if err == sql.ErrNoRows {
		return nil, nil
	}
	return j, err
}

// RequestPromotionJobCancel sets the cancel flag; the service stops before
// the next promotion (the one in progress always completes).
func (m *Manager) RequestPromotionJobCancel(ctx context.Context, jobID string) error {
	db, _, err := m.GetDB()
	if err != nil {
		return err
	}
	return execJobUpdate(ctx, db, `UPDATE [FIN].[KAS_TP_PROMO_JOBS] SET TP_CANCEL_REQUESTED = 'Y' WHERE TP_JOB_ID = @p1`,
		strings.TrimSpace(jobID))
}

// execJobUpdate runs a job-table update that must neither hang on a row
// lock held by the service nor silently update nothing.
func execJobUpdate(ctx context.Context, db *sql.DB, query string, args ...any) error {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	res, err := db.ExecContext(ctx, "SET LOCK_TIMEOUT 10000; "+query, args...)
	if err != nil {
		if strings.Contains(err.Error(), "1222") || ctx.Err() != nil {
			return fmt.Errorf("the job row is locked by the running service (waited 10 s); try again after the current promotion: %w", err)
		}
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return fmt.Errorf("no job row was updated (job finished already, or the loader login cannot update FIN.KAS_TP_PROMO_JOBS)")
	}
	return nil
}

// MarkPromotionJobAbandoned closes a RUNNING job whose service process
// died (no progress for a long time), so a new run can be started.
func (m *Manager) MarkPromotionJobAbandoned(ctx context.Context, jobID string, reason string) error {
	db, _, err := m.GetDB()
	if err != nil {
		return err
	}
	return execJobUpdate(ctx, db, `
		UPDATE [FIN].[KAS_TP_PROMO_JOBS]
		SET TP_JOB_STATUS = 'ABANDONED', TP_JOB_MESSAGE = LEFT(@p2, 150), TP_JOB_ENDED = GETDATE()
		WHERE TP_JOB_ID = @p1 AND TP_JOB_STATUS IN ('QUEUED', 'RUNNING')`,
		strings.TrimSpace(jobID), reason)
}
