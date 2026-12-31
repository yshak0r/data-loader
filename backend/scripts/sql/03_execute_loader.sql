/* ============================================================================
COMPLETE LOADER - RECORD-LEVEL TRACKING, PER-RECORD TRANSACTIONS
----------------------------------------------------------------------------
Source : KAS_DC_LOADS rows with STATUS_FLAG = 'V' in DATA_CAPTURE_IN_USE warehouses
Tracker: #LOAD_TRACK (temp table, one row per source record, one column per
target table). Column values:
NOT_REQUIRED  table does not apply to this record
PENDING       required, not finished yet
SUCCESS       inserted/updated and verified, record committed
FAILED        this is the insert/update that raised the error
ROLLED_BACK   succeeded inside the transaction, then undone
NOT_ATTEMPTED required, but never reached (earlier step failed)

Each source record is processed in its OWN transaction (TRY/CATCH):
- all target tables succeed + verification passes -> KAS_DC_LOADS 'P' / 'Populated'
- any failure -> ROLLBACK of that record only -> 'F' / 'Failed to populate due to: ...'
Records are processed one at a time, so a failure never touches other records.

HISTORY (INV_TRANSACTIONS / INV_TRANSACTION_LINES) is written inside the same per-record loop, right AFTER the
inventory record is committed as 'P', in its own small transaction + TRY/CATCH. A history failure never rolls back
the inventory load and never changes the record's 'P' status; it is only reported in the tracker history columns.

This is ONE batch on purpose (no GO): variables and the table variable that
survives ROLLBACK must live across the whole run.
========================================================================== */
SET NOCOUNT ON;

SET XACT_ABORT ON;

-- ---------------------------------------------------------------------------
-- 0. Assign unique line numbers per plate in the staging table
--    (offset by the lines the plate already has, so a re-run after a partial load cannot collide)
-- ---------------------------------------------------------------------------
WITH
    N AS (
        SELECT s.DC_LICENSE_PLATE_LINE, ROW_NUMBER() OVER (
                PARTITION BY
                    s.COMPANY_CODE, s.DC_LICENSE_PLATE_ID
                ORDER BY s.GEM_DBKEY
            )
            -- continue after the lines this plate already has (e.g. populated by an earlier run),
            -- so re-loading only the failed rows never reuses a line number
            + ISNULL(
                (
                    SELECT MAX(L.DC_LICENSE_PLATE_LINE)
                    FROM DC_LICENSE_PLATE_LINES L
                    WHERE
                        L.COMPANY_CODE = s.COMPANY_CODE
                        AND L.DC_LICENSE_PLATE_ID = s.DC_LICENSE_PLATE_ID
                ), 0
            ) AS rn
        FROM KAS_DC_LOADS s
        WHERE
            s.STATUS_FLAG = 'V'
            AND s.WAREHOUSE IN (
                SELECT WC.WAREHOUSE
                FROM WAREHOUSE_CONTROLS WC
                WHERE
                    WC.DATA_CAPTURE_IN_USE = 'Y'
            )
    )
UPDATE N
SET
    DC_LICENSE_PLATE_LINE = rn;

-- ---------------------------------------------------------------------------
-- 1. Constants / variables
-- ---------------------------------------------------------------------------
DECLARE @Q_SOURCE_MODULE   VARCHAR(10) = 'IC';   
DECLARE @Q_LINE_TYPE       VARCHAR(10) = 'S';
DECLARE @Q_RECORD_TYPE     VARCHAR(10) = 'O';
DECLARE @Q_ADJ_TYPE        VARCHAR(10) = 'R';
DECLARE @Q_ALL_WAREHOUSES  VARCHAR(50) = '**';
-- Status code of the on-hand (QOH) inventory status. IC_PRODUCT_STATUS must ALWAYS hold a QOH row for every
-- part/warehouse/UOM that has a row in another status (QC, QR, ...), because a status transfer locks the QOH row.
DECLARE @Q_QOH_STATUS    VARCHAR(10) = 'QOH';

DECLARE @Q_COMPANY_CODE  VARCHAR(50);
DECLARE @Q_STATUS_CODE   VARCHAR(10);
DECLARE @Q_PART_CODE     VARCHAR(100);
DECLARE @Q_LOT_NUMBER    VARCHAR(100);
DECLARE @Q_TTYPE         VARCHAR(50);
DECLARE @Q_COUNTER       BIGINT;
DECLARE @Q_CANDIDATE     VARCHAR(100);
DECLARE @Q_MANUAL_FLAG   VARCHAR(20);
DECLARE @Q_ROW_COUNT     INT;
DECLARE @Q_ATTEMPTS      INT;
DECLARE @Q_DOC_NBR       VARCHAR(100);
DECLARE @Q_LINE_NBR      INT;
DECLARE @Q_FIRST_LINE    INT;
DECLARE @Q_NEW_DOC       BIT;
DECLARE @Q_NEW_LINE      BIT;
-- FIX 1: ONE derivation of the original-document reference, used by all three tables
DECLARE @Q_ORIG_DOC_NBR  VARCHAR(30);          -- ORIGINAL_DOCUMENT_NUMBER (same value in header, plate line, plate line detail)
DECLARE @Q_ORIG_DOC_LINE VARCHAR(30);          -- ORIGINAL_DOCUMENT_LINE
DECLARE @Q_ORIG_DOC_SEQ  INT = 0;              -- ORIGINAL_DOCUMENT_SEQUENCE
-- the header (IC_QUALITY_DOCS) is ONE row per doc, so it cannot hold a per-line value: it gets the doc's first line
DECLARE @Q_HDR_DOC_LINE  VARCHAR(30);
DECLARE @Q_PLATE_ID      VARCHAR(30);
DECLARE @Q_MOVE          VARCHAR(20);
DECLARE @Q_ODL           INT;
DECLARE @Q_DOC_REF       VARCHAR(30);   -- DC_LICENSE_PLATE_LINES.DOC_REFERENCE (movement code transaction number)
-- FIX 2: tolerance for quantity comparisons (rounding to the column scale)
DECLARE @QtyTol          DECIMAL(28,10) = 0.0001;
-- BIN_LOCATION_DETAILS quantity / weight / volume (LB_S_L_WTVOL rules)
DECLARE @BinQty  DECIMAL(28,10), @BinWt DECIMAL(28,10), @BinVol DECIMAL(28,10);
-- new bin rows take the product-unit value, unconverted (as ROSS does)
DECLARE @NewWt   DECIMAL(28,10), @NewVol DECIMAL(28,10);
-- Stored values of IC_WEIGHT_FROM_CONTROL / IC_VOLUME_FROM_CONTROL.
-- Codes as listed in IC_WTVOL_FROM_CONTROL_CODES.
DECLARE @WvFixed     VARCHAR(10) = 'F';    -- IC_WTVOL_FIXED
DECLARE @WvActual    VARCHAR(10) = 'A';   -- IC_WTVOL_ACTUAL
DECLARE @WvInventory VARCHAR(10) = 'I';   -- IC_WTVOL_INVENTORY
DECLARE @WvPackaged  VARCHAR(10) = 'P';   -- IC_WTVOL_PACKAGED

DECLARE @Cat          VARCHAR(2);
DECLARE @HasBin       BIT;
DECLARE @HasLot       BIT;
DECLARE @NeedQuality  BIT;
DECLARE @Step         SYSNAME;
DECLARE @FailStep     SYSNAME;
DECLARE @Bad          SYSNAME;
DECLARE @Committed    BIT;
DECLARE @ErrNum       INT;
DECLARE @ErrLine      INT;
DECLARE @ErrMsg       NVARCHAR(4000);
DECLARE @FullMsg      NVARCHAR(4000);
DECLARE @VMsg         NVARCHAR(2048);
DECLARE @MsgMax       INT;
DECLARE @Seq          INT = 0;     -- position of the record being processed
DECLARE @NextSeq      INT;

-- Survive ROLLBACK (unlike temp tables): in-flight progress of the current record
DECLARE @Steps TABLE (TBL SYSNAME NOT NULL PRIMARY KEY);
DECLARE @Chk   TABLE (TBL SYSNAME NOT NULL PRIMARY KEY, FOUND BIT NOT NULL);

-- Respect the real size of KAS_DC_LOADS.RS_MESSAGE_TEXT (full text also kept in #LOAD_TRACK)
SELECT @MsgMax = CHARACTER_MAXIMUM_LENGTH
FROM INFORMATION_SCHEMA.COLUMNS
WHERE TABLE_NAME = 'KAS_DC_LOADS' AND COLUMN_NAME = 'RS_MESSAGE_TEXT';
IF @MsgMax IS NULL OR @MsgMax = -1 OR @MsgMax > 4000 SET @MsgMax = 4000;

-- ---------------------------------------------------------------------------
-- 2. Tracking table  (types of key columns are cloned from the source table)
-- ---------------------------------------------------------------------------
IF OBJECT_ID('tempdb..#LOAD_TRACK') IS NOT NULL DROP TABLE #LOAD_TRACK;

SELECT TOP (0)
       ISNULL(K.GEM_DBKEY, K.GEM_DBKEY) AS GEM_DBKEY,   -- ISNULL() so an IDENTITY property is not copied
       K.COMPANY_CODE, K.DC_LICENSE_PLATE_ID, K.DC_LICENSE_PLATE_LINE,
       K.WAREHOUSE, K.PART_CODE, K.IC_LOT_NUMBER, K.IC_STATUS_CODE
INTO #LOAD_TRACK
FROM KAS_DC_LOADS K;

ALTER TABLE #LOAD_TRACK ADD
    SEQ              INT NULL,            -- processing order (set below)
    PRODUCT_CATEGORY VARCHAR(2) NULL,     -- SN = standard/non-packaged, SP = standard/packaged, PN = potency/non-packaged
    DC_LICENSE_PLATES VARCHAR(15) NOT NULL DEFAULT 'NOT_REQUIRED',
    DC_LICENSE_PLATE_LINES VARCHAR(15) NOT NULL DEFAULT 'NOT_REQUIRED',
    IC_BIN_DETAIL_STATUS VARCHAR(15) NOT NULL DEFAULT 'NOT_REQUIRED',
    IC_LOT_STATUS VARCHAR(15) NOT NULL DEFAULT 'NOT_REQUIRED',
    IC_PRODUCT_STATUS VARCHAR(15) NOT NULL DEFAULT 'NOT_REQUIRED',
    PART_BATCHES VARCHAR(15) NOT NULL DEFAULT 'NOT_REQUIRED',
    BIN_LOCATION_DETAILS VARCHAR(15) NOT NULL DEFAULT 'NOT_REQUIRED',
    DC_LICENSE_PLATE_LINE_DETAILS VARCHAR(15) NOT NULL DEFAULT 'NOT_REQUIRED',
    IC_QUALITY_DOCS VARCHAR(15) NOT NULL DEFAULT 'NOT_REQUIRED',
    IC_QUALITY_DOC_LINES VARCHAR(15) NOT NULL DEFAULT 'NOT_REQUIRED',
    IC_QUALITY_DOC_LINE_DETAILS VARCHAR(15) NOT NULL DEFAULT 'NOT_REQUIRED',
    FINAL_STATUS     VARCHAR(1)    NULL,  -- 'P' / 'F'
    FAIL_TABLE       SYSNAME       NULL,
    ERROR_NUMBER     INT           NULL,
    ERROR_LINE       INT           NULL,
    ERROR_MESSAGE    NVARCHAR(4000) NULL,
    PROCESSED_AT     DATETIME2     NULL,
    -- history tables (written after the inventory record is committed; never affect FINAL_STATUS)
    -- NOT_REQUIRED = inventory record did not load; SUCCESS = row inserted; EXISTS = row already there
    -- (normal for a header shared by several records); FAILED / ROLLED_BACK / NOT_ATTEMPTED as for the inventory tables
    INV_TRANSACTIONS      VARCHAR(15)    NOT NULL DEFAULT 'NOT_REQUIRED',
    INV_TRANSACTION_LINES VARCHAR(15)    NOT NULL DEFAULT 'NOT_REQUIRED',
    INV_TRANSACTION_DETAILS VARCHAR(15)    NOT NULL DEFAULT 'NOT_REQUIRED',
    IC_MOVEMENTS          VARCHAR(15)    NOT NULL DEFAULT 'NOT_REQUIRED',
    DC_LICENSE_PLATE_HISTORY VARCHAR(15)    NOT NULL DEFAULT 'NOT_REQUIRED',
    IC_LOT_TRACE           VARCHAR(15)    NOT NULL DEFAULT 'NOT_REQUIRED',
    HIST_ERROR_NUMBER     INT            NULL,
    HIST_ERROR_LINE       INT            NULL,
    HIST_ERROR_MESSAGE    NVARCHAR(4000) NULL;

INSERT INTO #LOAD_TRACK
    (GEM_DBKEY, COMPANY_CODE, DC_LICENSE_PLATE_ID, DC_LICENSE_PLATE_LINE, WAREHOUSE,
     PART_CODE, IC_LOT_NUMBER, IC_STATUS_CODE, PRODUCT_CATEGORY, DC_LICENSE_PLATES, DC_LICENSE_PLATE_LINES, IC_BIN_DETAIL_STATUS, IC_LOT_STATUS, IC_PRODUCT_STATUS, PART_BATCHES, BIN_LOCATION_DETAILS, DC_LICENSE_PLATE_LINE_DETAILS, IC_QUALITY_DOCS, IC_QUALITY_DOC_LINES, IC_QUALITY_DOC_LINE_DETAILS)
SELECT K.GEM_DBKEY, K.COMPANY_CODE, K.DC_LICENSE_PLATE_ID, K.DC_LICENSE_PLATE_LINE, K.WAREHOUSE,
       K.PART_CODE, K.IC_LOT_NUMBER, K.IC_STATUS_CODE, X.CAT,
       CASE WHEN X.CAT IS NULL THEN 'NOT_ATTEMPTED' ELSE 'PENDING' END

, -- DC_LICENSE_PLATES
CASE
    WHEN X.CAT IS NULL THEN 'NOT_ATTEMPTED'
    ELSE 'PENDING'
END, -- DC_LICENSE_PLATE_LINES
CASE
    WHEN X.CAT IS NOT NULL
    AND ISNULL(K.BIN_LOCATION, '') <> '' THEN 'PENDING'
    ELSE 'NOT_REQUIRED'
END, -- IC_BIN_DETAIL_STATUS
CASE
    WHEN X.CAT IS NOT NULL
    AND ISNULL(K.IC_LOT_NUMBER, '') <> '' THEN 'PENDING'
    ELSE 'NOT_REQUIRED'
END, -- IC_LOT_STATUS
CASE
    WHEN X.CAT IS NOT NULL THEN 'PENDING'
    ELSE 'NOT_REQUIRED'
END, -- IC_PRODUCT_STATUS
CASE
    WHEN X.CAT IS NOT NULL
    AND ISNULL(K.IC_LOT_NUMBER, '') <> '' THEN 'PENDING'
    ELSE 'NOT_REQUIRED'
END, -- PART_BATCHES
CASE
    WHEN X.CAT IS NOT NULL
    AND ISNULL(K.BIN_LOCATION, '') <> '' THEN 'PENDING'
    ELSE 'NOT_REQUIRED'
END, -- BIN_LOCATION_DETAILS
Q.QREQ,
Q.QREQ,
Q.QREQ,
Q.QREQ -- DC_LICENSE_PLATE_LINE_DETAILS, IC_QUALITY_DOCS, IC_QUALITY_DOC_LINES, IC_QUALITY_DOC_LINE_DETAILS
FROM
    KAS_DC_LOADS K
    LEFT JOIN PRODUCT_MASTER PM ON PM.PART_CODE = K.PART_CODE
    CROSS APPLY (
        SELECT
            CASE
                WHEN PM.IC_PRODUCT_UOM_CONTROL = 'S'
                AND PM.IC_PACKAGED_PRODUCT = 'N' THEN 'SN'
                WHEN PM.IC_PRODUCT_UOM_CONTROL = 'S'
                AND PM.IC_PACKAGED_PRODUCT = 'Y' THEN 'SP'
                WHEN PM.IC_PRODUCT_UOM_CONTROL = 'P'
                AND PM.IC_PACKAGED_PRODUCT = 'N' THEN 'PN'
            END AS CAT
    ) X
    CROSS APPLY (
        SELECT
            CASE
                WHEN X.CAT IS NOT NULL
                AND K.IC_STATUS_CODE IN ('QC', 'QR', 'CQC')
                AND NOT EXISTS (
                    SELECT 1
                    FROM DC_LICENSE_PLATE_LINE_DETAILS d
                    WHERE
                        d.COMPANY_CODE = K.COMPANY_CODE
                        AND d.DC_LICENSE_PLATE_ID = K.DC_LICENSE_PLATE_ID
                        AND d.DC_LICENSE_PLATE_LINE = K.DC_LICENSE_PLATE_LINE
                ) THEN 'PENDING'
                ELSE 'NOT_REQUIRED'
            END AS QREQ
    ) Q
WHERE
    K.STATUS_FLAG = 'V'
    AND K.WAREHOUSE IN (
        SELECT WC.WAREHOUSE
        FROM WAREHOUSE_CONTROLS WC
        WHERE
            WC.DATA_CAPTURE_IN_USE = 'Y'
    );

-- GEM_DBKEY identifies each record everywhere below: it must exist and be unique
IF EXISTS (SELECT 1 FROM #LOAD_TRACK WHERE GEM_DBKEY IS NULL)
    THROW 51050, 'KAS_DC_LOADS has rows with a NULL GEM_DBKEY. The loader identifies records by GEM_DBKEY, so fix those rows first.', 1;

IF EXISTS (SELECT 1 FROM #LOAD_TRACK GROUP BY GEM_DBKEY HAVING COUNT(*) > 1)
    THROW 51051, 'KAS_DC_LOADS has duplicate GEM_DBKEY values. The loader identifies records by GEM_DBKEY, so it must be unique.', 1;

-- Fix the processing order once, so the loop walks the records instead of re-sorting them every time
;
WITH S AS (SELECT SEQ, ROW_NUMBER() OVER (ORDER BY COMPANY_CODE, DC_LICENSE_PLATE_ID,
                                                    DC_LICENSE_PLATE_LINE, GEM_DBKEY) AS rn
            FROM #LOAD_TRACK)
UPDATE S SET SEQ = rn;

CREATE UNIQUE CLUSTERED INDEX IX_LT_SEQ ON #LOAD_TRACK (SEQ);
CREATE UNIQUE INDEX IX_LT_KEY ON #LOAD_TRACK (GEM_DBKEY);

-- Records the loader has no population path for are failed up front (never silently skipped)
UPDATE #LOAD_TRACK
SET FINAL_STATUS  = 'F',
    FAIL_TABLE    = 'PRE-PROCESSING',
    ERROR_MESSAGE = N'Part not found in PRODUCT_MASTER or unsupported IC_PRODUCT_UOM_CONTROL / IC_PACKAGED_PRODUCT combination (loader handles S/N, S/Y and P/N only)',
    PROCESSED_AT  = SYSDATETIME()
WHERE PRODUCT_CATEGORY IS NULL;

-- ---------------------------------------------------------------------------
-- 2b. TRANSACTION NUMBERS are taken RECORD BY RECORD inside the record's own transaction (start of section 4),
--     so a failed record rolls its number back with it.
--       QC / CQC / QR : BGNQC / BGNQR -> DC_LICENSE_PLATE_LINES.DOC_REFERENCE = ORIGINAL_DOCUMENT_NUMBER, plus the line
--       QOH (other)   : BGNQOH        -> DC_LICENSE_PLATE_LINES.DOC_REFERENCE only
--     @OrigDocScope = 'LPN'    one transaction number per LPN and movement code; its lines are numbered 1..n   (default)
--                   = 'RECORD' every record gets its own transaction number, line always 1
-- ---------------------------------------------------------------------------
DECLARE @OrigDocScope VARCHAR(10) = 'LPN';

UPDATE K
SET K.STATUS_FLAG     = 'F',
    K.RS_MESSAGE_TEXT = LEFT('Failed to populate due to: ' + T.ERROR_MESSAGE, @MsgMax)
FROM KAS_DC_LOADS K
JOIN #LOAD_TRACK T ON T.GEM_DBKEY = K.GEM_DBKEY
WHERE T.FINAL_STATUS = 'F' AND K.STATUS_FLAG = 'V';

-- ---------------------------------------------------------------------------
-- 3. Work tables (all clones/typed from the source so no type guessing)
-- ---------------------------------------------------------------------------
IF OBJECT_ID('tempdb..#R')         IS NOT NULL DROP TABLE #R;
IF OBJECT_ID('tempdb..#RU')        IS NOT NULL DROP TABLE #RU;
IF OBJECT_ID('tempdb..#QDOC_MAP')  IS NOT NULL DROP TABLE #QDOC_MAP;
IF OBJECT_ID('tempdb..#ODN_MAP')   IS NOT NULL DROP TABLE #ODN_MAP;
IF OBJECT_ID('tempdb..#QLINE_MAP') IS NOT NULL DROP TABLE #QLINE_MAP;
IF OBJECT_ID('tempdb..#RUN_BATCH') IS NOT NULL DROP TABLE #RUN_BATCH;
IF OBJECT_ID('tempdb..#RUN_ROWS')  IS NOT NULL DROP TABLE #RUN_ROWS;
IF OBJECT_ID('tempdb..#PS_BEFORE') IS NOT NULL DROP TABLE #PS_BEFORE;
IF OBJECT_ID('tempdb..#BL_BEFORE') IS NOT NULL DROP TABLE #BL_BEFORE;

-- #R : the single source record currently being processed
SELECT TOP (0)
       ISNULL(K.GEM_DBKEY, K.GEM_DBKEY) AS GEM_DBKEY,
       K.COMPANY_CODE, K.WAREHOUSE, K.BIN_LOCATION, K.DC_LICENSE_PLATE_ID, K.DC_LICENSE_PLATE_LINE,
       K.DC_PARENT_LICENSE_PLATE_ID, K.PART_CODE, K.IC_LOT_NUMBER, K.IC_STATUS_CODE,
       K.QTY_1, K.UOM_1, K.QTY_2, K.UOM_2, K.UNIT_COST, K.BATCH_DATE, K.BEST_BEFORE_DATE, K.CREATION_DATE
INTO #R
FROM KAS_DC_LOADS K;
ALTER TABLE #R ADD ORIGINAL_DOCUMENT_NUMBER VARCHAR(30) NULL, ORIGINAL_DOCUMENT_LINE VARCHAR(30) NULL,
                   CAT VARCHAR(2) NULL, IC_RETEST_DAYS INT NULL, DIVISION VARCHAR(100) NULL,
                   INV_UOM VARCHAR(50) NULL, INV_QTY DECIMAL(28,10) NULL, CONV_MATCHES INT NULL;

-- #RU : unit-of-measure rows of the current record (what feeds the three inventory-status tables)
CREATE TABLE #RU (UOM VARCHAR(50) NOT NULL, UOM_TYPE VARCHAR(10) NOT NULL, QTY DECIMAL(28,10) NULL);

-- Quality-doc bookkeeping (temp-table changes are rolled back together with the record)
-- transaction number already taken in this run for an LPN, and the last line used under it
CREATE TABLE #ODN_MAP (COMPANY_CODE VARCHAR(50) NOT NULL, MOVEMENT_CODE VARCHAR(20) NOT NULL,
                       DC_LICENSE_PLATE_ID VARCHAR(30) NOT NULL, TRANS_NBR VARCHAR(30) NOT NULL, LAST_LINE INT NOT NULL);
CREATE TABLE #QDOC_MAP  (COMPANY_CODE VARCHAR(50) NOT NULL, PART_CODE VARCHAR(100) NOT NULL,
                         IC_LOT_NUMBER VARCHAR(100) NOT NULL, IC_STATUS_CODE VARCHAR(10) NOT NULL,
                         QUALITY_DOC_NBR VARCHAR(100) NOT NULL);
CREATE TABLE #QLINE_MAP (COMPANY_CODE VARCHAR(50) NOT NULL, QUALITY_DOC_NBR VARCHAR(100) NOT NULL,
                         WAREHOUSE VARCHAR(50) NOT NULL, BIN_LOCATION VARCHAR(100) NULL,
                         QUALITY_DOC_LINE_NBR INT NOT NULL);
-- PART_BATCHES rows created earlier in THIS run (only those get QTY_RECEIVED accumulated)
CREATE TABLE #RUN_BATCH (COMPANY_CODE VARCHAR(50) NOT NULL, PART_CODE VARCHAR(100) NOT NULL,
                         WAREHOUSE VARCHAR(50) NOT NULL, IC_LOT_NUMBER VARCHAR(100) NOT NULL);

-- keys of inventory rows created earlier in THIS run (lets several source records of one key add up,
-- while a row that pre-existed the run is reported as a duplicate)
CREATE TABLE #RUN_ROWS (TBL SYSNAME NOT NULL, KEYTEXT NVARCHAR(900) NOT NULL);

-- FIX 2: quantity of each inventory-status key BEFORE the record's steps (OLD_QTY NULL = row did not exist)
CREATE TABLE #PS_BEFORE (UOM VARCHAR(50) NOT NULL, UOM_TYPE VARCHAR(10) NOT NULL,
                         OLD_QTY DECIMAL(28,10) NULL, REC_QTY DECIMAL(28,10) NOT NULL);
CREATE TABLE #BL_BEFORE (TBL SYSNAME NOT NULL, UOM VARCHAR(50) NOT NULL, UOM_TYPE VARCHAR(10) NOT NULL,
                         OLD_QTY DECIMAL(28,10) NULL, REC_QTY DECIMAL(28,10) NOT NULL);

-- History variables (INV_TRANSACTIONS / INV_TRANSACTION_LINES /INV_TRANSACTION_DETAILS /IC_MOVEMENTS /DC_LICENSE_PLATE_HISTORY, /IC_LOT_TRACE, written per record after the inventory commit)
DECLARE @HNo        VARCHAR(1)   = 'N';                -- ROSS #NO (STATUS_FLAG of a new transaction)
DECLARE @HUser      VARCHAR(100) = SUSER_SNAME();
-- Transfer cost constants (ROSS IC_L_GET_TRANSFER_COST uses PARAMETER("LANGUAGE_YES") and PARAMETER("TRANSFER_COST_METHOD_*")).
-- Method/YES values confirmed from the ROSS parameter table. @HTcActive (STATUS_ACTIVE) still needs confirming.
DECLARE @HTcYes         VARCHAR(10) = 'Y';   -- LANGUAGE_YES
DECLARE @HTcFixed       VARCHAR(10) = '3';   -- TRANSFER_COST_METHOD_FIXED
DECLARE @HTcIncremental VARCHAR(10) = '1';   -- TRANSFER_COST_METHOD_INCREMENT
DECLARE @HTcMultiplier  VARCHAR(10) = '2';   -- TRANSFER_COST_METHOD_MULTIPLY
DECLARE @HTcActive      VARCHAR(10) = 'A';   -- PARAMETER("STATUS_ACTIVE") for PRODUCT_WAREHOUSE.ACTIVATION_STATUS
DECLARE @HNow       DATETIME;
DECLARE @HToday     DATETIME;
DECLARE @HStep      SYSNAME;
DECLARE @HHdrRows   INT, @HLineRows INT, @HFound INT;
DECLARE @HErrNum    INT, @HErrLine INT, @HErrMsg NVARCHAR(4000);
DECLARE @HDetails   INT;  
DECLARE @HICMovements  INT;      
DECLARE @HDCLicensePlateHistory INT;       
DECLARE @HLotTrace INT;      

-- ---------------------------------------------------------------------------
-- 4. Process ONE SOURCE RECORD AT A TIME
-- ---------------------------------------------------------------------------
WHILE 1 = 1
BEGIN
    -- 4a. pick the next unprocessed record by position (always moves forward, so it cannot loop on one record)
    SET @NextSeq = NULL;
    SELECT TOP (1) @NextSeq = T.SEQ
    FROM #LOAD_TRACK T
    WHERE T.SEQ > @Seq AND T.FINAL_STATUS IS NULL
    ORDER BY T.SEQ;
    IF @NextSeq IS NULL BREAK;                  -- nothing left
    SET @Seq = @NextSeq;

    DELETE FROM #R;
    INSERT INTO #R
        (GEM_DBKEY, COMPANY_CODE, WAREHOUSE, BIN_LOCATION, DC_LICENSE_PLATE_ID, DC_LICENSE_PLATE_LINE,
         DC_PARENT_LICENSE_PLATE_ID, PART_CODE, IC_LOT_NUMBER, IC_STATUS_CODE, QTY_1, UOM_1, QTY_2, UOM_2,
         UNIT_COST, BATCH_DATE, BEST_BEFORE_DATE, CREATION_DATE, ORIGINAL_DOCUMENT_NUMBER, ORIGINAL_DOCUMENT_LINE,
         CAT, IC_RETEST_DAYS, DIVISION)
    SELECT K.GEM_DBKEY, K.COMPANY_CODE, K.WAREHOUSE, ISNULL(K.BIN_LOCATION,''), K.DC_LICENSE_PLATE_ID,
           K.DC_LICENSE_PLATE_LINE, ISNULL(K.DC_PARENT_LICENSE_PLATE_ID,''), K.PART_CODE,
           ISNULL(K.IC_LOT_NUMBER,''), K.IC_STATUS_CODE, K.QTY_1, K.UOM_1, K.QTY_2, K.UOM_2,
           K.UNIT_COST, K.BATCH_DATE, K.BEST_BEFORE_DATE, K.CREATION_DATE,
           K.ORIGINAL_DOCUMENT_NUMBER, K.ORIGINAL_DOCUMENT_LINE,
           T.PRODUCT_CATEGORY, PM.IC_RETEST_DAYS, WC.DIVISION
    FROM #LOAD_TRACK T
    JOIN KAS_DC_LOADS K        ON K.GEM_DBKEY = T.GEM_DBKEY
    LEFT JOIN PRODUCT_MASTER PM ON PM.PART_CODE = K.PART_CODE
    LEFT JOIN WAREHOUSE_CONTROLS WC ON WC.COMPANY_CODE = K.COMPANY_CODE AND WC.WAREHOUSE = K.WAREHOUSE
    WHERE T.SEQ = @Seq;

    IF NOT EXISTS (SELECT 1 FROM #R) CONTINUE;  -- source row vanished; stays unprocessed (visible in the summary)

    DELETE FROM @Steps;
    DELETE FROM @Chk;
    SET @Step = N'PRE-PROCESSING';
    SET @FailStep = NULL;
    SET @Committed = 0;
    SET @Q_DOC_NBR = NULL;
    SET @Q_ORIG_DOC_NBR = NULL;
    SET @Q_ORIG_DOC_LINE = NULL;
    SET @Q_HDR_DOC_LINE = NULL;
    SET @Q_DOC_REF = NULL;

    BEGIN TRY
        -- 4b. record preparation (conversions) - outside the transaction, but inside TRY
        SELECT @Cat = CAT FROM #R;
        SELECT @HasBin = CASE WHEN BIN_LOCATION   <> '' THEN 1 ELSE 0 END,
               @HasLot = CASE WHEN IC_LOT_NUMBER  <> '' THEN 1 ELSE 0 END FROM #R;
        SELECT @NeedQuality = CASE WHEN T.IC_QUALITY_DOCS = 'PENDING' THEN 1 ELSE 0 END
        FROM #LOAD_TRACK T JOIN #R r ON r.GEM_DBKEY = T.GEM_DBKEY;

        IF @Cat = 'SN'
            UPDATE #R SET INV_QTY = 0;                       -- not packaged: no separate capacity quantity

        IF @Cat = 'SP'                                       -- packaging qty converted to the inventory (capacity) unit
            UPDATE r
            SET r.INV_UOM = PM.IC_UNIT_CAPACITY,
                r.INV_QTY = FIN.RS_UOM_CONVERSION(r.COMPANY_CODE, r.PART_CODE, r.UOM_1, PM.IC_UNIT_CAPACITY, r.QTY_1)
            FROM #R r JOIN PRODUCT_MASTER PM ON PM.PART_CODE = r.PART_CODE;

        IF @Cat = 'SP' AND EXISTS (SELECT 1 FROM #R
                                   WHERE NULLIF(LTRIM(RTRIM(INV_UOM)), '') IS NULL OR INV_QTY IS NULL OR INV_QTY = -999999)
            THROW 51031, 'Packaged part: IC_UNIT_CAPACITY is blank or the UOM conversion failed.', 1;

        IF @Cat = 'SP'
        BEGIN
                -- round the converted quantity to the unit's IC_DECIMALS before anything is written
                DECLARE @RoundMode INT = 0;          -- 0 = nearest, 1 = drop the fraction
                UPDATE r SET r.INV_QTY = ROUND(r.INV_QTY, U.IC_DECIMALS, @RoundMode)
                FROM #R r JOIN IC_PRODUCT_MASTER_UNITS U
                  ON U.COMPANY_CODE = r.COMPANY_CODE AND U.PART_CODE = r.PART_CODE
                 AND U.UNIT_OF_MEASURE = r.INV_UOM AND U.IC_PRODUCT_UOM_TYPE = 'I';

                IF EXISTS (SELECT 1 FROM #R WHERE INV_QTY = 0)
                BEGIN
                    DECLARE @ZeroMsg NVARCHAR(200);
                    SELECT @ZeroMsg = N'1, FATAL, P_90422, Zero costing quantity found for ' + INV_UOM FROM #R;
                    THROW 51076, @ZeroMsg, 1;
                END;
        END;

        IF @Cat = 'PN'                                       -- SLBS = LBS * ACTBRX / STDBRX (Brix formula)
        BEGIN
            UPDATE r
            SET r.CONV_MATCHES = F.N_MATCH,
                r.INV_UOM = CASE WHEN F.N_MATCH = 1 THEN F.ACT_UOM END,
                r.INV_QTY = CASE WHEN F.N_MATCH = 1 THEN F.ACT_QTY END
            FROM #R r
            CROSS APPLY (
                SELECT MIN(X.ACT_UOM) AS ACT_UOM, MIN(X.ACT_QTY) AS ACT_QTY,
                       COUNT(DISTINCT CONCAT(X.ACT_UOM, '|', X.ACT_QTY)) AS N_MATCH
                FROM (SELECT puc.UNIT_TO AS ACT_UOM,
                             -- actual value of the lot if it has one, otherwise the product default (new lot)
                             r.QTY_1 * COALESCE(LC.CHARACTERISTIC_NUMERIC, PCL.IC_DEF_CHAR_NUMERIC)
                                     / NULLIF(PC.IC_DEF_CHAR_NUMERIC, 0) AS ACT_QTY
                      FROM PART_UOM_CONVERSIONS puc
                      JOIN SYS_FORMULA_DEFINITIONS fd_lot
                           ON fd_lot.SYS_FORMULA_CODE = puc.SYS_FORMULA_CODE AND fd_lot.SYS_DEFINITION_TYPE = 'L'
                      JOIN SYS_FORMULA_DEFINITIONS fd_prod
                           ON fd_prod.SYS_FORMULA_CODE = puc.SYS_FORMULA_CODE AND fd_prod.SYS_DEFINITION_TYPE = 'P'
                      JOIN IC_PRODUCT_CHARACTERISTICS PCL
                           ON PCL.COMPANY_CODE = r.COMPANY_CODE AND PCL.PART_CODE = r.PART_CODE
                          AND PCL.CHARACTERISTIC_CODE = fd_lot.CHARACTERISTIC_CODE
                      LEFT JOIN IC_LOT_CHARACTERISTICS LC
                           ON LC.COMPANY_CODE = r.COMPANY_CODE AND LC.WAREHOUSE = r.WAREHOUSE
                          AND LC.PART_CODE = r.PART_CODE AND LC.IC_LOT_NUMBER = r.IC_LOT_NUMBER
                          AND LC.CHARACTERISTIC_CODE = fd_lot.CHARACTERISTIC_CODE
                      JOIN IC_PRODUCT_CHARACTERISTICS PC
                           ON PC.COMPANY_CODE = r.COMPANY_CODE AND PC.PART_CODE = r.PART_CODE
                          AND PC.CHARACTERISTIC_CODE = fd_prod.CHARACTERISTIC_CODE
                      WHERE puc.PART_CODE = r.PART_CODE
                        AND puc.UNIT_FROM = r.UOM_1
                        AND puc.SYS_FORMULA_CODE <> '') X
            ) F;

            IF EXISTS (SELECT 1 FROM #R WHERE CONV_MATCHES > 1)
                THROW 51034, 'More than one different formula-driven UOM conversion matches this part/lot/UOM; the target unit and quantity are ambiguous.', 1;

            IF EXISTS (SELECT 1 FROM #R WHERE INV_UOM IS NULL OR INV_QTY IS NULL OR INV_QTY = -999999)
                THROW 51030, 'No usable formula-driven UOM conversion (PART_UOM_CONVERSIONS / SYS_FORMULA_DEFINITIONS / IC_PRODUCT_CHARACTERISTICS default or IC_LOT_CHARACTERISTICS value; STDBRX must be non-zero) for this part/lot/UOM.', 1;
        END;

        -- UOM rows feeding bin / lot / product status:
        --   SN: ('I', UOM_1) ; SP: ('P', UOM_1) + ('I', capacity UOM) ; PN: ('I', LBS) + ('I', SLBS)
        DELETE FROM #RU;
        INSERT INTO #RU (UOM, UOM_TYPE, QTY)
        SELECT V.UOM, V.UOM_TYPE, SUM(V.QTY)
        FROM #R r
        CROSS APPLY (VALUES (1, CASE WHEN r.CAT = 'SP' THEN 'P' ELSE 'I' END, ISNULL(r.UOM_1,''), ISNULL(r.QTY_1,0)),
                            (2, 'I', r.INV_UOM, r.INV_QTY)) V (SEQ, UOM_TYPE, UOM, QTY)
        WHERE (V.SEQ = 1 AND r.CAT = 'SN')
           OR NULLIF(LTRIM(RTRIM(V.UOM)), '') IS NOT NULL
        GROUP BY V.UOM, V.UOM_TYPE;

        -- ================= TRANSACTION FOR THIS SOURCE RECORD =================
        BEGIN TRANSACTION;

        -- ---- TRANSACTION NUMBER (movement code) ------------------------------
        -- Every record takes its transaction number from INVENTORY_MOVEMENTS_CONTROL (read, then +1, like ROSS):
        --   QC / CQC / QR records : BGNQC / BGNQR  -> the number is DOC_REFERENCE and also ORIGINAL_DOCUMENT_NUMBER,
        --                           the line under it is ORIGINAL_DOCUMENT_LINE
        --   all other (QOH) records: BGNQOH        -> the number is DOC_REFERENCE only (no original document)
        -- Done inside the record's transaction: if the record fails, the counter, the number and the line roll back with it.
        SET @Step = N'TRANSACTION NUMBER';
        SELECT @Q_COMPANY_CODE = CONVERT(VARCHAR(50), COMPANY_CODE),
               @Q_STATUS_CODE  = CONVERT(VARCHAR(10), IC_STATUS_CODE),
               @Q_PLATE_ID     = CONVERT(VARCHAR(30), DC_LICENSE_PLATE_ID)
        FROM #R;

        SET @Q_MOVE = CASE WHEN @NeedQuality = 0 THEN 'BGNQOH'
                           WHEN UPPER(LTRIM(RTRIM(@Q_STATUS_CODE))) = 'QR' THEN 'BGNQR'
                           ELSE 'BGNQC' END;
        SET @Q_ORIG_DOC_NBR = NULL;
        SET @Q_ODL = NULL;

        -- same LPN already numbered in this run (same movement code) -> same transaction number, next line under it
        IF @OrigDocScope = 'LPN'
            SELECT @Q_ORIG_DOC_NBR = TRANS_NBR, @Q_ODL = LAST_LINE + 1
            FROM #ODN_MAP
            WHERE COMPANY_CODE = @Q_COMPANY_CODE AND MOVEMENT_CODE = @Q_MOVE AND DC_LICENSE_PLATE_ID = @Q_PLATE_ID;

        IF @Q_ORIG_DOC_NBR IS NULL
        BEGIN
            SET @Q_COUNTER = NULL; SET @Q_MANUAL_FLAG = NULL;
            SELECT @Q_COUNTER = TRY_CONVERT(BIGINT, TRANSACTION_NUMBER),
                   @Q_MANUAL_FLAG = UPPER(LTRIM(RTRIM(CONVERT(VARCHAR(20), MANUAL_NUMBER))))
            FROM INVENTORY_MOVEMENTS_CONTROL WITH (UPDLOCK, HOLDLOCK)
            WHERE COMPANY_CODE = @Q_COMPANY_CODE AND MOVEMENT_CODE = @Q_MOVE;

            IF @@ROWCOUNT <> 1
                THROW 51060, 'Expected exactly one INVENTORY_MOVEMENTS_CONTROL row for this company and movement code (BGNQOH / BGNQC / BGNQR). Run the preliminary query first.', 1;
            IF @Q_COUNTER IS NULL
                THROW 51061, 'INVENTORY_MOVEMENTS_CONTROL.TRANSACTION_NUMBER is not a valid integer.', 1;
            IF @Q_MANUAL_FLAG IS NULL OR @Q_MANUAL_FLAG NOT IN ('N', 'NO', '0', 'FALSE', '#NO')
                THROW 51062, 'The movement code is manually numbered (or MANUAL_NUMBER is unrecognized). Automatic numbering was stopped.', 1;

            UPDATE INVENTORY_MOVEMENTS_CONTROL
            SET TRANSACTION_NUMBER = @Q_COUNTER + 1
            WHERE COMPANY_CODE = @Q_COMPANY_CODE AND MOVEMENT_CODE = @Q_MOVE;
            IF @@ROWCOUNT <> 1
                THROW 51063, 'Failed to increment exactly one INVENTORY_MOVEMENTS_CONTROL counter row.', 1;

            SET @Q_ORIG_DOC_NBR = CONVERT(VARCHAR(30), @Q_COUNTER);
            SET @Q_ODL = 1;
            INSERT INTO #ODN_MAP (COMPANY_CODE, MOVEMENT_CODE, DC_LICENSE_PLATE_ID, TRANS_NBR, LAST_LINE)
            VALUES (@Q_COMPANY_CODE, @Q_MOVE, @Q_PLATE_ID, @Q_ORIG_DOC_NBR, 1);
        END
        ELSE
            UPDATE #ODN_MAP SET LAST_LINE = @Q_ODL
            WHERE COMPANY_CODE = @Q_COMPANY_CODE AND MOVEMENT_CODE = @Q_MOVE AND DC_LICENSE_PLATE_ID = @Q_PLATE_ID;

        SET @Q_DOC_REF = @Q_ORIG_DOC_NBR;           -- DC_LICENSE_PLATE_LINES.DOC_REFERENCE, all records

        IF @NeedQuality = 1
        BEGIN
            SET @Q_ORIG_DOC_LINE = CONVERT(VARCHAR(30), @Q_ODL);
            SET @Q_HDR_DOC_LINE  = @Q_ORIG_DOC_LINE;   -- header, plate line, plate line detail: same transaction number / line
            SET @Q_ORIG_DOC_SEQ  = 0;

            -- store them on the staging record (rolled back with the record if it fails)
            UPDATE K
            SET K.ORIGINAL_DOCUMENT_NUMBER = @Q_ORIG_DOC_NBR, K.ORIGINAL_DOCUMENT_LINE = @Q_ORIG_DOC_LINE
            FROM KAS_DC_LOADS K JOIN #R r ON r.GEM_DBKEY = K.GEM_DBKEY;
            IF @@ROWCOUNT <> 1
                THROW 51033, 'Could not store ORIGINAL_DOCUMENT_NUMBER / ORIGINAL_DOCUMENT_LINE on KAS_DC_LOADS for this record.', 1;
        END
        ELSE
        BEGIN
            -- no original document for non-quality (QOH) records
            SET @Q_ORIG_DOC_NBR = NULL;
            SET @Q_ORIG_DOC_LINE = NULL;
        END;

        -- ---- DC_LICENSE_PLATE_LINES ------------------------------------------
        SET @Step = N'DC_LICENSE_PLATE_LINES';
        IF EXISTS (SELECT 1 FROM DC_LICENSE_PLATE_LINES T JOIN #R r
                   ON T.COMPANY_CODE = r.COMPANY_CODE AND T.DC_LICENSE_PLATE_ID = r.DC_LICENSE_PLATE_ID
                  AND T.DC_LICENSE_PLATE_LINE = r.DC_LICENSE_PLATE_LINE)
            THROW 51040, 'Duplicate key: DC_LICENSE_PLATE_LINES already contains this company/plate/line.', 1;
INSERT INTO DC_LICENSE_PLATE_LINES
(
    COMPANY_CODE,
    DC_LICENSE_PLATE_ID,
    DC_LICENSE_PLATE_LINE,
    PART_CODE,
    IC_LOT_NUMBER,
    MH_NUMBER,
    IC_STATUS_CODE,
    QUANTITY_1,
    UOM_1,
    QUANTITY_2,
    UOM_2,
    DOC_REFERENCE,
    DOC_LINE,
    PHYS_COUNT_NUMBER,
    COUNT_SEQ_NUMBER,
    DC_TARE_WEIGHT_1,
    DC_TARE_WEIGHT_2,
    DC_TARE_UNIT,
    AR_DIVISION,
    DESPATCH_NOTE,
    DESPATCH_LINE,
    AP_DIVISION,
    GRN_NUMBER,
    GRN_LINE_NUMBER,
    FACTORY,
    JOB_NUMBER,
    PROCESS_STAGE,
    COUNT_SEQ,
    SOURCE_MODULE,
    CREDIT_NOTE_NUMBER,
    CREDIT_NOTE_LINE_NUMBER,
    ORIG_BIN_LOCATION,
    ORIG_SOURCE_MODULE,
    ORIGINAL_DOCUMENT_NUMBER,
    ORIGINAL_DOCUMENT_LINE,
    ORIGINAL_DOCUMENT_SEQUENCE,
    COUNT_QUANTITY_1,
    COUNT_QUANTITY_2,
    COUNT_WAREHOUSE,
    WOM_WO_ID,
    WOL_WO_LN_NUM,
    EQM_EQP_ID,
    CAM_ACCT_ID,
    DIFFERENCE_QUANTITY_1,
    DIFFERENCE_QUANTITY_2,
    INVOICE_NUMBER,
    INVOICE_LINE_NUMBER,
    INVOICE_SEQUENCE,
    DC_CASE_SERIAL_NUMBER,
    EAN_NUMBER
)
SELECT
    s.COMPANY_CODE,
    s.DC_LICENSE_PLATE_ID,
    s.DC_LICENSE_PLATE_LINE,
    s.PART_CODE,
    ISNULL(s.IC_LOT_NUMBER, '') AS IC_LOT_NUMBER,
    0 AS MH_NUMBER,
    s.IC_STATUS_CODE,
    ISNULL(s.QTY_1, 0) AS QUANTITY_1,
    ISNULL(s.UOM_1, '') AS UOM_1,
    ISNULL(s.QTY_2, 0) AS QUANTITY_2,
    ISNULL(s.UOM_2, '') AS UOM_2,
    ISNULL(@Q_DOC_REF, '') AS DOC_REFERENCE,
    ISNULL(@Q_ODL, 1) AS DOC_LINE,   -- transaction line under DOC_REFERENCE (= ORIGINAL_DOCUMENT_LINE for QC/CQC/QR)
    0 AS PHYS_COUNT_NUMBER,
    0 AS COUNT_SEQ_NUMBER,
    0.0000 AS DC_TARE_WEIGHT_1,
    0.0000 AS DC_TARE_WEIGHT_2,
    '' AS DC_TARE_UNIT,
    '' AS AR_DIVISION,
    0 AS DESPATCH_NOTE,
    '' AS DESPATCH_LINE,
    '' AS AP_DIVISION,
    '' AS GRN_NUMBER,
    '' AS GRN_LINE_NUMBER,
    '' AS FACTORY,
    '' AS JOB_NUMBER,
    '' AS PROCESS_STAGE,
    0 AS COUNT_SEQ,
    'IC' AS SOURCE_MODULE,
    0 AS CREDIT_NOTE_NUMBER,
    0 AS CREDIT_NOTE_LINE_NUMBER,
    '' AS ORIG_BIN_LOCATION,
    '' AS ORIG_SOURCE_MODULE,
    '' AS ORIGINAL_DOCUMENT_NUMBER,
    '' AS ORIGINAL_DOCUMENT_LINE,
    0 AS ORIGINAL_DOCUMENT_SEQUENCE,
    0.000000 AS COUNT_QUANTITY_1,
    0.000000 AS COUNT_QUANTITY_2,
    '' AS COUNT_WAREHOUSE,
    0 AS WOM_WO_ID,
    0 AS WOL_WO_LN_NUM,
    '' AS EQM_EQP_ID,
    '' AS CAM_ACCT_ID,
    0.000000 AS DIFFERENCE_QUANTITY_1,
    0.000000 AS DIFFERENCE_QUANTITY_2,
    '' AS INVOICE_NUMBER,
    '' AS INVOICE_LINE_NUMBER,
    '' AS INVOICE_SEQUENCE,
    '' AS DC_CASE_SERIAL_NUMBER,
    '' AS EAN_NUMBER
        FROM #R s;
        INSERT INTO @Steps (TBL) VALUES (N'DC_LICENSE_PLATE_LINES');

        -- ---- DC_LICENSE_PLATES (header, once per plate) ----------------------
        SET @Step = N'DC_LICENSE_PLATES';
INSERT INTO DC_LICENSE_PLATES
(
    COMPANY_CODE,
    DC_LICENSE_PLATE_ID,
    WAREHOUSE,
    BIN_LOCATION,
    DC_EQUIPMENT_TARE_WEIGHT,
    DC_EQUIPMENT_TARE_UNIT,
    DC_LICENSE_PLATE_STATUS,
    DC_PARENT_LICENSE_PLATE_ID,
    DC_ASN_LOAD_CARRIER_TYPE,
    WH_XFER_DOC_REFERENCE,
    SOURCE_WAREHOUSE
)
SELECT
    s.COMPANY_CODE,
    s.DC_LICENSE_PLATE_ID,
    s.WAREHOUSE,
    ISNULL(s.BIN_LOCATION, '') AS BIN_LOCATION,
    0 AS DC_EQUIPMENT_TARE_WEIGHT,
    '' AS DC_EQUIPMENT_TARE_UNIT,
    'ACTIVE' AS DC_LICENSE_PLATE_STATUS,
    ISNULL(s.DC_PARENT_LICENSE_PLATE_ID, '') AS DC_PARENT_LICENSE_PLATE_ID,
    '' AS DC_ASN_LOAD_CARRIER_TYPE,
    '' AS WH_XFER_DOC_REFERENCE,
    '' AS SOURCE_WAREHOUSE
        FROM #R s
        WHERE NOT EXISTS (SELECT 1 FROM DC_LICENSE_PLATES p
                          WHERE p.COMPANY_CODE = s.COMPANY_CODE
                            AND p.DC_LICENSE_PLATE_ID = s.DC_LICENSE_PLATE_ID);
        INSERT INTO @Steps (TBL) VALUES (N'DC_LICENSE_PLATES');

        -- ---- FIX 2: remember bin / lot quantities before they change (used by the end-of-record check) ----
        DELETE FROM #BL_BEFORE;
        IF @HasBin = 1
            INSERT INTO #BL_BEFORE (TBL, UOM, UOM_TYPE, OLD_QTY, REC_QTY)
            SELECT N'IC_BIN_DETAIL_STATUS', X.UOM, X.UOM_TYPE, T.IC_QUANTITY, ISNULL(X.QTY, 0)
            FROM #R r CROSS JOIN #RU X
            LEFT JOIN IC_BIN_DETAIL_STATUS T WITH (UPDLOCK, HOLDLOCK)
                   ON T.COMPANY_CODE = r.COMPANY_CODE AND T.WAREHOUSE = r.WAREHOUSE
                  AND T.BIN_LOCATION = r.BIN_LOCATION AND T.PART_CODE = r.PART_CODE
                  AND ISNULL(T.IC_LOT_NUMBER,'') = r.IC_LOT_NUMBER AND T.IC_LOT_SEQUENCE = 0
                  AND T.IC_STATUS_CODE = r.IC_STATUS_CODE
                  AND T.UNIT_OF_MEASURE = X.UOM AND T.IC_PRODUCT_UOM_TYPE = X.UOM_TYPE;
        IF @HasLot = 1
            INSERT INTO #BL_BEFORE (TBL, UOM, UOM_TYPE, OLD_QTY, REC_QTY)
            SELECT N'IC_LOT_STATUS', X.UOM, X.UOM_TYPE, T.IC_QUANTITY, ISNULL(X.QTY, 0)
            FROM #R r CROSS JOIN #RU X
            LEFT JOIN IC_LOT_STATUS T WITH (UPDLOCK, HOLDLOCK)
                   ON T.COMPANY_CODE = r.COMPANY_CODE AND T.WAREHOUSE = r.WAREHOUSE
                  AND T.PART_CODE = r.PART_CODE AND T.IC_LOT_NUMBER = r.IC_LOT_NUMBER
                  AND T.IC_STATUS_CODE = r.IC_STATUS_CODE AND T.IC_LOT_SEQUENCE = 0
                  AND T.UNIT_OF_MEASURE = X.UOM AND T.IC_PRODUCT_UOM_TYPE = X.UOM_TYPE;

        -- ---- IC_BIN_DETAIL_STATUS --------------------------------------------
        IF @HasBin = 1
        BEGIN
            SET @Step = N'IC_BIN_DETAIL_STATUS';
            -- 1) AMBIGUITY GUARD (replaces the old 'row already exists' error): an existing row is now ADDED TO, like ROSS does.
            --    Only stop if the key matches more than one row, because then it is unclear which row should receive the quantity.
            IF EXISTS (SELECT 1 FROM IC_BIN_DETAIL_STATUS T
                       JOIN #R r ON T.COMPANY_CODE = r.COMPANY_CODE AND T.WAREHOUSE = r.WAREHOUSE
                                AND T.BIN_LOCATION = r.BIN_LOCATION AND T.PART_CODE = r.PART_CODE
                                AND ISNULL(T.IC_LOT_NUMBER,'') = r.IC_LOT_NUMBER AND T.IC_LOT_SEQUENCE = 0
                                AND T.IC_STATUS_CODE = r.IC_STATUS_CODE
                       JOIN #RU X ON T.UNIT_OF_MEASURE = X.UOM AND T.IC_PRODUCT_UOM_TYPE = X.UOM_TYPE
                       GROUP BY X.UOM, X.UOM_TYPE HAVING COUNT(*) > 1)
                THROW 51045, 'Ambiguous: IC_BIN_DETAIL_STATUS holds more than one row for this company/warehouse/bin/part/lot/status/UOM, so the quantity cannot be added safely.', 1;

            -- 2) existing row (from an earlier run OR created earlier in this run): add the quantity
            UPDATE T SET T.IC_QUANTITY = T.IC_QUANTITY + X.QTY
            FROM IC_BIN_DETAIL_STATUS T
            JOIN #R r ON T.COMPANY_CODE = r.COMPANY_CODE AND T.WAREHOUSE = r.WAREHOUSE
                      AND T.BIN_LOCATION = r.BIN_LOCATION AND T.PART_CODE = r.PART_CODE
                      AND ISNULL(T.IC_LOT_NUMBER,'') = r.IC_LOT_NUMBER AND T.IC_LOT_SEQUENCE = 0
                      AND T.IC_STATUS_CODE = r.IC_STATUS_CODE
            JOIN #RU X ON T.UNIT_OF_MEASURE = X.UOM AND T.IC_PRODUCT_UOM_TYPE = X.UOM_TYPE;

            -- 3) insert what does not exist yet
            INSERT INTO IC_BIN_DETAIL_STATUS
            (COMPANY_CODE, WAREHOUSE, BIN_LOCATION, PART_CODE, IC_LOT_NUMBER, IC_LOT_SEQUENCE, IC_STATUS_CODE,
             MH_NUMBER, UNIT_OF_MEASURE, IC_PRODUCT_UOM_TYPE, IC_QUANTITY, IC_QTY_PICKED, IC_QTY_IN_DESPATCH,
             IC_QTY_AWAITING_CONFIRM_OUT, GEM_ARCHIVE_FLAG)
            SELECT r.COMPANY_CODE, r.WAREHOUSE, r.BIN_LOCATION, r.PART_CODE, r.IC_LOT_NUMBER, 0, r.IC_STATUS_CODE,
                   '', X.UOM, X.UOM_TYPE, X.QTY, 0, 0, 0, ''
            FROM #R r CROSS JOIN #RU X
            WHERE NOT EXISTS (SELECT 1 FROM IC_BIN_DETAIL_STATUS T
                              WHERE T.COMPANY_CODE = r.COMPANY_CODE AND T.WAREHOUSE = r.WAREHOUSE
                                AND T.BIN_LOCATION = r.BIN_LOCATION AND T.PART_CODE = r.PART_CODE
                                AND ISNULL(T.IC_LOT_NUMBER,'') = r.IC_LOT_NUMBER AND T.IC_LOT_SEQUENCE = 0
                                AND T.IC_STATUS_CODE = r.IC_STATUS_CODE
                                AND T.UNIT_OF_MEASURE = X.UOM AND T.IC_PRODUCT_UOM_TYPE = X.UOM_TYPE);
            
            -- 4) remember the keys created in this run (rolled back together with the record)
            INSERT INTO #RUN_ROWS (TBL, KEYTEXT)
            SELECT N'IC_BIN_DETAIL_STATUS', CONCAT(r.COMPANY_CODE,'|',r.WAREHOUSE,'|',r.BIN_LOCATION,'|',r.PART_CODE,'|',r.IC_LOT_NUMBER,'|',r.IC_STATUS_CODE,'|',X.UOM,'|',X.UOM_TYPE)
            FROM #R r CROSS JOIN #RU X
            WHERE NOT EXISTS (SELECT 1 FROM #RUN_ROWS RR WHERE RR.TBL = N'IC_BIN_DETAIL_STATUS' AND RR.KEYTEXT = CONCAT(r.COMPANY_CODE,'|',r.WAREHOUSE,'|',r.BIN_LOCATION,'|',r.PART_CODE,'|',r.IC_LOT_NUMBER,'|',r.IC_STATUS_CODE,'|',X.UOM,'|',X.UOM_TYPE));
            INSERT INTO @Steps (TBL) VALUES (N'IC_BIN_DETAIL_STATUS');
        END;

        -- ---- IC_LOT_STATUS ---------------------------------------------------
        IF @HasLot = 1
        BEGIN
            SET @Step = N'IC_LOT_STATUS';
            -- 1) AMBIGUITY GUARD (replaces the old 'row already exists' error): an existing row is now ADDED TO, like ROSS does.
            --    Only stop if the key matches more than one row, because then it is unclear which row should receive the quantity.
            IF EXISTS (SELECT 1 FROM IC_LOT_STATUS T
                       JOIN #R r ON T.COMPANY_CODE = r.COMPANY_CODE AND T.WAREHOUSE = r.WAREHOUSE
                                AND T.PART_CODE = r.PART_CODE AND T.IC_LOT_NUMBER = r.IC_LOT_NUMBER
                                AND T.IC_STATUS_CODE = r.IC_STATUS_CODE AND T.IC_LOT_SEQUENCE = 0
                       JOIN #RU X ON T.UNIT_OF_MEASURE = X.UOM AND T.IC_PRODUCT_UOM_TYPE = X.UOM_TYPE
                       GROUP BY X.UOM, X.UOM_TYPE HAVING COUNT(*) > 1)
                THROW 51046, 'Ambiguous: IC_LOT_STATUS holds more than one row for this company/warehouse/part/lot/status/UOM, so the quantity cannot be added safely.', 1;

            -- 2) existing row (from an earlier run OR created earlier in this run): add the quantity
            UPDATE T SET T.IC_QUANTITY = T.IC_QUANTITY + X.QTY
            FROM IC_LOT_STATUS T
            JOIN #R r ON T.COMPANY_CODE = r.COMPANY_CODE AND T.WAREHOUSE = r.WAREHOUSE
                      AND T.PART_CODE = r.PART_CODE AND T.IC_LOT_NUMBER = r.IC_LOT_NUMBER
                      AND T.IC_STATUS_CODE = r.IC_STATUS_CODE AND T.IC_LOT_SEQUENCE = 0
            JOIN #RU X ON T.UNIT_OF_MEASURE = X.UOM AND T.IC_PRODUCT_UOM_TYPE = X.UOM_TYPE;

            -- 3) insert what does not exist yet
            INSERT INTO IC_LOT_STATUS
            (COMPANY_CODE, WAREHOUSE, PART_CODE, IC_LOT_NUMBER, IC_STATUS_CODE, IC_LOT_SEQUENCE, UNIT_OF_MEASURE,
             IC_PRODUCT_UOM_TYPE, IC_QUANTITY, IC_QTY_PICKED, IC_QTY_IN_DESPATCH, IC_QTY_RESERVED,
             IC_QTY_AWAITING_CONFIRM_OUT, GEM_ARCHIVE_FLAG)
            SELECT r.COMPANY_CODE, r.WAREHOUSE, r.PART_CODE, r.IC_LOT_NUMBER, r.IC_STATUS_CODE, 0, X.UOM,
                   X.UOM_TYPE, X.QTY, 0, 0, 0, 0, ''
            FROM #R r CROSS JOIN #RU X
            WHERE NOT EXISTS (SELECT 1 FROM IC_LOT_STATUS T
                              WHERE T.COMPANY_CODE = r.COMPANY_CODE AND T.WAREHOUSE = r.WAREHOUSE
                                AND T.PART_CODE = r.PART_CODE AND T.IC_LOT_NUMBER = r.IC_LOT_NUMBER
                                AND T.IC_STATUS_CODE = r.IC_STATUS_CODE AND T.IC_LOT_SEQUENCE = 0
                                AND T.UNIT_OF_MEASURE = X.UOM AND T.IC_PRODUCT_UOM_TYPE = X.UOM_TYPE);
            
            -- 4) remember the keys created in this run (rolled back together with the record)
            INSERT INTO #RUN_ROWS (TBL, KEYTEXT)
            SELECT N'IC_LOT_STATUS', CONCAT(r.COMPANY_CODE,'|',r.WAREHOUSE,'|',r.PART_CODE,'|',r.IC_LOT_NUMBER,'|',r.IC_STATUS_CODE,'|',X.UOM,'|',X.UOM_TYPE)
            FROM #R r CROSS JOIN #RU X
            WHERE NOT EXISTS (SELECT 1 FROM #RUN_ROWS RR WHERE RR.TBL = N'IC_LOT_STATUS' AND RR.KEYTEXT = CONCAT(r.COMPANY_CODE,'|',r.WAREHOUSE,'|',r.PART_CODE,'|',r.IC_LOT_NUMBER,'|',r.IC_STATUS_CODE,'|',X.UOM,'|',X.UOM_TYPE));
            INSERT INTO @Steps (TBL) VALUES (N'IC_LOT_STATUS');
        END;

        -- ---- IC_PRODUCT_STATUS -----------------------------------------------
        -- FIX 2: the key (company/warehouse/part/status/UOM/UOM type) has no lot or bin, so the row very often
        -- exists already. The record's quantity is ALWAYS added to an existing row (no #RUN_ROWS join), and only
        -- keys that do not exist are inserted. UPDATE runs before INSERT so a new row is not added to twice.
        SET @Step = N'IC_PRODUCT_STATUS';

        -- 1) capture the quantity of every key before this step (NULL = row does not exist yet)
        DELETE FROM #PS_BEFORE;
        INSERT INTO #PS_BEFORE (UOM, UOM_TYPE, OLD_QTY, REC_QTY)
        SELECT X.UOM, X.UOM_TYPE, T.IC_QUANTITY, ISNULL(X.QTY, 0)
        FROM #R r CROSS JOIN #RU X
        LEFT JOIN IC_PRODUCT_STATUS T WITH (UPDLOCK, HOLDLOCK)
               ON T.COMPANY_CODE = r.COMPANY_CODE AND T.WAREHOUSE = r.WAREHOUSE
              AND T.PART_CODE = r.PART_CODE AND T.IC_STATUS_CODE = r.IC_STATUS_CODE
              AND T.UNIT_OF_MEASURE = X.UOM AND T.IC_PRODUCT_UOM_TYPE = X.UOM_TYPE;

        -- 2) add the record's quantity to the rows that already exist (every UOM / UOM type row on its own key)
        UPDATE T SET T.IC_QUANTITY = T.IC_QUANTITY + ISNULL(X.QTY, 0)
        FROM IC_PRODUCT_STATUS T
        JOIN #R r ON T.COMPANY_CODE = r.COMPANY_CODE AND T.WAREHOUSE = r.WAREHOUSE
                 AND T.PART_CODE = r.PART_CODE AND T.IC_STATUS_CODE = r.IC_STATUS_CODE
        JOIN #RU X ON T.UNIT_OF_MEASURE = X.UOM AND T.IC_PRODUCT_UOM_TYPE = X.UOM_TYPE;

        -- 3) insert only the keys that do not exist
        INSERT INTO IC_PRODUCT_STATUS
        (COMPANY_CODE, WAREHOUSE, PART_CODE, IC_STATUS_CODE, UNIT_OF_MEASURE, IC_PRODUCT_UOM_TYPE, IC_QUANTITY,
         IC_QTY_PICKED, IC_QTY_IN_DESPATCH, IC_QTY_RESERVED, IC_QTY_AWAITING_CONFIRM_OUT)
        SELECT r.COMPANY_CODE, r.WAREHOUSE, r.PART_CODE, r.IC_STATUS_CODE, X.UOM, X.UOM_TYPE, ISNULL(X.QTY, 0), 0, 0, 0, 0
        FROM #R r CROSS JOIN #RU X
        WHERE NOT EXISTS (SELECT 1 FROM IC_PRODUCT_STATUS T
                          WHERE T.COMPANY_CODE = r.COMPANY_CODE AND T.WAREHOUSE = r.WAREHOUSE
                            AND T.PART_CODE = r.PART_CODE AND T.IC_STATUS_CODE = r.IC_STATUS_CODE
                            AND T.UNIT_OF_MEASURE = X.UOM AND T.IC_PRODUCT_UOM_TYPE = X.UOM_TYPE);
        -- 4) QOH ANCHOR ROW: a record that is NOT in QOH status (QC / QR / CQC / ...) must still leave a QOH row on
        --    IC_PRODUCT_STATUS for the same company/warehouse/part/UOM/UOM type, with quantity 0, otherwise the later
        --    QC/QR -> QOH transfer cannot lock the QOH row (P_90435). An existing QOH row is left exactly as it is
        --    (its quantity belongs to QOH records / earlier loads); only missing keys are inserted, at 0.
        IF UPPER(LTRIM(RTRIM((SELECT TOP (1) IC_STATUS_CODE FROM #R)))) <> UPPER(@Q_QOH_STATUS)
            INSERT INTO IC_PRODUCT_STATUS
            (COMPANY_CODE, WAREHOUSE, PART_CODE, IC_STATUS_CODE, UNIT_OF_MEASURE, IC_PRODUCT_UOM_TYPE, IC_QUANTITY,
             IC_QTY_PICKED, IC_QTY_IN_DESPATCH, IC_QTY_RESERVED, IC_QTY_AWAITING_CONFIRM_OUT)
            SELECT r.COMPANY_CODE, r.WAREHOUSE, r.PART_CODE, @Q_QOH_STATUS, X.UOM, X.UOM_TYPE, 0, 0, 0, 0, 0
            FROM #R r CROSS JOIN #RU X
            WHERE NOT EXISTS (SELECT 1 FROM IC_PRODUCT_STATUS T
                              WHERE T.COMPANY_CODE = r.COMPANY_CODE AND T.WAREHOUSE = r.WAREHOUSE
                                AND T.PART_CODE = r.PART_CODE AND T.IC_STATUS_CODE = @Q_QOH_STATUS
                                AND T.UNIT_OF_MEASURE = X.UOM AND T.IC_PRODUCT_UOM_TYPE = X.UOM_TYPE);
        -- (no #RUN_ROWS bookkeeping for this table any more; the quantity check is in the final validation)
        INSERT INTO @Steps (TBL) VALUES (N'IC_PRODUCT_STATUS');

        -- ---- PART_BATCHES ----------------------------------------------------
        IF @HasLot = 1
        BEGIN
            SET @Step = N'PART_BATCHES';
            -- a batch created earlier in this run by another record of the same lot: add this record's receipt
            UPDATE B SET B.QTY_RECEIVED = B.QTY_RECEIVED + r.QTY_1
            FROM PART_BATCHES B
            JOIN #R r ON B.COMPANY_CODE = r.COMPANY_CODE AND B.PART_CODE = r.PART_CODE
                     AND B.WAREHOUSE = r.WAREHOUSE AND B.IC_LOT_NUMBER = r.IC_LOT_NUMBER
            JOIN #RUN_BATCH RB ON RB.COMPANY_CODE = r.COMPANY_CODE AND RB.PART_CODE = r.PART_CODE
                              AND RB.WAREHOUSE = r.WAREHOUSE AND RB.IC_LOT_NUMBER = r.IC_LOT_NUMBER;

            INSERT INTO PART_BATCHES
            (COMPANY_CODE, PART_CODE, WAREHOUSE, BATCH_TYPE, QTY_COMMITTED_CURRENT, QTY_COMMITTED_FORWARD,
             QTY_COMMITTED_BACK, QTY_ORDERED_CURRENT, QTY_ORDERED_FORWARD, QTY_ORDERED_BACK, BATCH_DATE, UNIT_COST,
             CREATION_DATE, STATUS_FLAG, PHYS_COUNT_NUMBER, COUNT_SEQ_NUMBER, QTY_RECEIVED, USERNAME, QTY_TRANSIT_IN,
             QTY_TRANSIT_OUT, BEST_BEFORE_DATE, RECEIVED_DATE, RELEASE_DATE, IC_LOT_NUMBER, IC_VENDOR_LOT_NUMBER,
             IC_RETEST_DATE, IC_LAST_MOVEMENT_DATE, IC_CATCHWEIGHT_AVERAGE, IC_LAST_SPOT_COUNT_DATE,
             IC_LAST_CYCLE_COUNT_DATE, IC_LAST_PHYSICAL_COUNT_DATE, LAST_COUNT_DATE, RCS_CONVERSION_STATUS,
             PA_PROJECT_CODE, PA_WBS_NUMBER, MANUFACTURING_DATE, REWORK_FACTORY, REWORK_JOB, WITHDRAW_STATUS,
             TRACE_UNIT_COST)
            SELECT r.COMPANY_CODE, r.PART_CODE, r.WAREHOUSE, 'R',
                   0.000000, 0.000000, 0.000000, 0.000000, 0.000000, 0.000000,
                   ISNULL(r.BATCH_DATE, ''),
                   ISNULL(r.UNIT_COST, 0),
                   GETDATE(), '', 0, 0,
                   r.QTY_1,
                   '', 0.000000, 0.000000,
                   -- date defaults differ per product category exactly as in the original three loaders
                   CASE r.CAT WHEN 'SN' THEN ISNULL(r.BEST_BEFORE_DATE, '1858-11-17')
                              WHEN 'SP' THEN ISNULL(r.BEST_BEFORE_DATE, '')
                              ELSE r.CREATION_DATE END,
                   GETDATE(), GETDATE(), r.IC_LOT_NUMBER, '',
                   CASE r.CAT WHEN 'SN' THEN ISNULL(DATEADD(DAY, r.IC_RETEST_DAYS, r.CREATION_DATE), '1858-11-17')
                              ELSE DATEADD(DAY, r.IC_RETEST_DAYS, r.CREATION_DATE) END,
                   '18581117', 0.000000, '18581117', '18581117', '18581117', '18581117', '',
                   '', '',
                   CASE r.CAT WHEN 'SN' THEN ISNULL(r.CREATION_DATE, '1858-11-17')
                              WHEN 'SP' THEN ISNULL(r.CREATION_DATE, '')
                              ELSE r.CREATION_DATE END,
                   '', '', '', 0
            FROM #R r
            WHERE NOT EXISTS (SELECT 1 FROM PART_BATCHES B
                              WHERE B.COMPANY_CODE = r.COMPANY_CODE AND B.PART_CODE = r.PART_CODE
                                AND B.WAREHOUSE = r.WAREHOUSE AND B.IC_LOT_NUMBER = r.IC_LOT_NUMBER);

            IF @@ROWCOUNT > 0
                INSERT INTO #RUN_BATCH (COMPANY_CODE, PART_CODE, WAREHOUSE, IC_LOT_NUMBER)
                SELECT COMPANY_CODE, PART_CODE, WAREHOUSE, IC_LOT_NUMBER FROM #R;

            -- potency lots: give the lot its characteristic rows from the product defaults (as new lots get them),
            -- so the actual value used for the conversion is stored with the lot. Existing rows are never changed.
            IF @Cat = 'PN'
                INSERT INTO IC_LOT_CHARACTERISTICS
                (COMPANY_CODE, WAREHOUSE, PART_CODE, IC_LOT_NUMBER, CHARACTERISTIC_CODE,
                 CHARACTERISTIC_NUMERIC, CHARACTERISTIC_TEXT, IC_DATATYPE_INDICATOR)
                SELECT r.COMPANY_CODE, r.WAREHOUSE, r.PART_CODE, r.IC_LOT_NUMBER, PC.CHARACTERISTIC_CODE,
                       ISNULL(PC.IC_DEF_CHAR_NUMERIC, 0), ISNULL(PC.IC_DEF_CHAR_TEXT, ''), ISNULL(PC.IC_DATATYPE_INDICATOR, '')
                FROM #R r
                JOIN IC_PRODUCT_CHARACTERISTICS PC ON PC.COMPANY_CODE = r.COMPANY_CODE AND PC.PART_CODE = r.PART_CODE
                WHERE ( PC.IC_CHARACTERISTIC_TYPE = '0'          -- characteristics copied to each lot
                        OR EXISTS (SELECT 1                     -- plus whatever the conversion formula reads from the lot
                                   FROM PART_UOM_CONVERSIONS puc
                                   JOIN SYS_FORMULA_DEFINITIONS fd
                                        ON fd.SYS_FORMULA_CODE = puc.SYS_FORMULA_CODE AND fd.SYS_DEFINITION_TYPE = 'L'
                                   WHERE puc.PART_CODE = r.PART_CODE AND puc.UNIT_FROM = r.UOM_1
                                     AND puc.SYS_FORMULA_CODE <> '' AND fd.CHARACTERISTIC_CODE = PC.CHARACTERISTIC_CODE) )
                  AND NOT EXISTS (SELECT 1 FROM IC_LOT_CHARACTERISTICS LC
                                  WHERE LC.COMPANY_CODE = r.COMPANY_CODE AND LC.WAREHOUSE = r.WAREHOUSE
                                    AND LC.PART_CODE = r.PART_CODE AND LC.IC_LOT_NUMBER = r.IC_LOT_NUMBER
                                    AND LC.CHARACTERISTIC_CODE = PC.CHARACTERISTIC_CODE);

            INSERT INTO @Steps (TBL) VALUES (N'PART_BATCHES');
        END;

        -- ---- BIN_LOCATION_DETAILS --------------------------------------------
        IF @HasBin = 1
        BEGIN
            SET @Step = N'BIN_LOCATION_DETAILS';
            DECLARE @CapUom VARCHAR(50), @WtCtl VARCHAR(10), @WtFrom VARCHAR(50), @WtPer DECIMAL(28,10), @WtUom VARCHAR(50),
                    @VolCtl VARCHAR(10), @VolFrom VARCHAR(50), @VolPer DECIMAL(28,10), @VolUom VARCHAR(50),
                    @BinWtUom VARCHAR(50), @BinVolUom VARCHAR(50), @SrcQty DECIMAL(28,10);

            SELECT @CapUom = PM.IC_UNIT_CAPACITY,
                   @WtCtl  = ISNULL(PM.IC_WEIGHT_FROM_CONTROL, ''), @WtFrom = PM.IC_UNIT_WEIGHT_FROM,
                   @WtPer  = ISNULL(PM.WEIGHT_GROSS, 0),            @WtUom  = PM.WEIGHT_UOM,
                   @VolCtl = ISNULL(PM.IC_VOLUME_FROM_CONTROL, ''), @VolFrom = PM.IC_UNIT_VOLUME_FROM,
                   @VolPer = ISNULL(PM.CUBIC_SIZE, 0),              @VolUom = PM.CUBIC_SIZE_UOM,
                   @BinWtUom = ISNULL(B.WEIGHT_UOM, ''),            @BinVolUom = ISNULL(B.CUBIC_SIZE_UOM, '')
            FROM #R r
            JOIN PRODUCT_MASTER PM ON PM.COMPANY_CODE = r.COMPANY_CODE AND PM.PART_CODE = r.PART_CODE
            LEFT JOIN BIN_LOCATIONS B ON B.COMPANY_CODE = r.COMPANY_CODE AND B.WAREHOUSE = r.WAREHOUSE
                                     AND B.BIN_LOCATION = r.BIN_LOCATION;

            -- as ROSS: infinite-capacity bins are never converted
            SELECT @BinWtUom  = CASE WHEN B.INFINITE_CAPACITY_WEIGHT = 'Y' THEN '' ELSE @BinWtUom END,
                   @BinVolUom = CASE WHEN B.INFINITE_CAPACITY_VOLUME = 'Y' THEN '' ELSE @BinVolUom END
            FROM #R r JOIN BIN_LOCATIONS B ON B.COMPANY_CODE = r.COMPANY_CODE AND B.WAREHOUSE = r.WAREHOUSE
                                          AND B.BIN_LOCATION = r.BIN_LOCATION;

            -- QTY_IN_BIN is held in the capacity unit (packaged parts: the converted quantity, not the pack count)
            SET @BinQty = NULL;
            SELECT @BinQty = QTY FROM #RU WHERE UOM = @CapUom AND UOM_TYPE = 'I';
            IF @BinQty IS NULL
                THROW 51070, 'No quantity in the capacity unit (IC_UNIT_CAPACITY) for this record.', 1;

            -- one pass for weight (@M = 1), one for volume (@M = 2), as in LB_S_L_WTVOL
            DECLARE @M INT, @Ctl VARCHAR(10), @From VARCHAR(50), @Per DECIMAL(28,10), @Uom VARCHAR(50),
                    @BinUom VARCHAR(50), @SrcUom VARCHAR(50), @Val DECIMAL(28,10);
            SET @M = 1;
            WHILE @M <= 2
            BEGIN
                SELECT @Ctl    = CASE @M WHEN 1 THEN @WtCtl    ELSE @VolCtl    END,
                       @From   = CASE @M WHEN 1 THEN @WtFrom   ELSE @VolFrom   END,
                       @Per    = CASE @M WHEN 1 THEN @WtPer    ELSE @VolPer    END,
                       @Uom    = CASE @M WHEN 1 THEN @WtUom    ELSE @VolUom    END,
                       @BinUom = CASE @M WHEN 1 THEN @BinWtUom ELSE @BinVolUom END;
                SELECT @Val = 0, @SrcQty = NULL, @SrcUom = NULL;
                IF @M = 1 SET @NewWt = 0 ELSE SET @NewVol = 0;

                IF @Ctl <> ''
                BEGIN
                    IF @Ctl = @WvPackaged
                    BEGIN
                        -- first quantity held in a pack unit, otherwise the capacity unit quantity
                        SELECT TOP (1) @SrcQty = V.QTY, @SrcUom = V.UOM
                        FROM #R r CROSS APPLY (VALUES (1, r.UOM_1, r.QTY_1), (2, r.UOM_2, r.QTY_2), (3, r.INV_UOM, r.INV_QTY)) V (N, UOM, QTY)
                        WHERE EXISTS (SELECT 1 FROM IC_PRODUCT_MASTER_UNITS U
                                      WHERE U.COMPANY_CODE = r.COMPANY_CODE AND U.PART_CODE = r.PART_CODE
                                        AND U.IC_PRODUCT_UOM_TYPE = 'P' AND U.UNIT_OF_MEASURE = V.UOM)
                        ORDER BY V.N;
                        IF @SrcUom IS NULL
                            SELECT @SrcQty = @BinQty, @SrcUom = @CapUom;
                    END
                    ELSE IF @Ctl IN (@WvFixed, @WvActual, @WvInventory)
                    BEGIN
                        -- ACTUAL reads the quantity held in the weight/volume unit; FIXED and INVENTORY read the FROM unit
                        SELECT TOP (1) @SrcQty = V.QTY, @SrcUom = V.UOM
                        FROM #R r CROSS APPLY (VALUES (1, r.UOM_1, r.QTY_1), (2, r.UOM_2, r.QTY_2), (3, r.INV_UOM, r.INV_QTY)) V (N, UOM, QTY)
                        WHERE V.UOM = CASE WHEN @Ctl = @WvActual THEN @Uom ELSE @From END
                        ORDER BY V.N;
                    END
                    ELSE
                        THROW 51071, 'Unknown or not yet configured weight/volume method (see the @Wv... values).', 1;

                    IF @SrcQty IS NULL
                        THROW 51072, 'No quantity in the unit required by the weight/volume method.', 1;

                    SET @Val = CASE WHEN @Ctl = @WvFixed THEN @SrcQty * @Per ELSE @SrcQty END;

                    -- INVENTORY / PACKAGED: convert to the product's weight or volume unit
                    IF (@Ctl = @WvInventory OR @Ctl = @WvPackaged) AND @Val <> 0 AND @SrcUom <> ISNULL(@Uom, '')
                        SELECT @Val = FIN.RS_UOM_CONVERSION(r.COMPANY_CODE, r.PART_CODE, @SrcUom, @Uom, @Val) FROM #R r;
                    IF @Val IS NULL OR @Val = -999999   -- -999999 = no conversion found
                        THROW 51073, 'Weight/volume unit conversion failed (check product and bin units).', 1;

                    IF @M = 1 SET @NewWt = @Val ELSE SET @NewVol = @Val;

                    -- convert to the bin's unit only when adding to an existing bin row
                    IF @Val <> 0 AND @BinUom <> '' AND @BinUom <> ISNULL(@Uom, '')
                       AND EXISTS (SELECT 1 FROM BIN_LOCATION_DETAILS D JOIN #R r
                                     ON D.COMPANY_CODE = r.COMPANY_CODE AND D.WAREHOUSE = r.WAREHOUSE
                                    AND D.BIN_LOCATION = r.BIN_LOCATION AND D.PART_CODE = r.PART_CODE
                                    AND ISNULL(D.IC_LOT_NUMBER,'') = r.IC_LOT_NUMBER)
                        SELECT @Val = FIN.RS_UOM_CONVERSION(r.COMPANY_CODE, r.PART_CODE, @Uom, @BinUom, @Val) FROM #R r;

                    IF @Val IS NULL OR @Val = -999999   -- -999999 = no conversion found
                        THROW 51073, 'Weight/volume unit conversion failed (check product and bin units).', 1;
                END;

                IF @M = 1 SET @BinWt = @Val ELSE SET @BinVol = @Val;
                SET @M += 1;
            END;
            -- 1) AMBIGUITY GUARD (replaces the old 'row already exists' error): an existing row is now ADDED TO, like ROSS does.
            --    Only stop if the key matches more than one row, because then it is unclear which row should receive the quantity.
            IF EXISTS (SELECT 1 FROM BIN_LOCATION_DETAILS T
                       JOIN #R r ON T.COMPANY_CODE = r.COMPANY_CODE AND T.WAREHOUSE = r.WAREHOUSE
                                AND T.BIN_LOCATION = r.BIN_LOCATION AND T.PART_CODE = r.PART_CODE
                                AND ISNULL(T.IC_LOT_NUMBER,'') = r.IC_LOT_NUMBER
                       GROUP BY r.GEM_DBKEY HAVING COUNT(*) > 1)
                THROW 51047, 'Ambiguous: BIN_LOCATION_DETAILS holds more than one row for this company/warehouse/bin/part/lot, so the quantity cannot be added safely.', 1;

            -- 2) existing row (from an earlier run OR created earlier in this run): add the quantity
            UPDATE T SET T.QTY_IN_BIN   = T.QTY_IN_BIN + @BinQty,
                         T.MH_CONVERSION_FACTOR = ISNULL(T.MH_CONVERSION_FACTOR, 0) + @BinQty,
                         T.WEIGHT_GROSS = ISNULL(T.WEIGHT_GROSS, 0) + @BinWt,
                         T.CUBIC_SIZE   = ISNULL(T.CUBIC_SIZE, 0) + @BinVol
            FROM BIN_LOCATION_DETAILS T
            JOIN #R r ON T.COMPANY_CODE = r.COMPANY_CODE AND T.WAREHOUSE = r.WAREHOUSE
                      AND T.BIN_LOCATION = r.BIN_LOCATION AND T.PART_CODE = r.PART_CODE
                      AND ISNULL(T.IC_LOT_NUMBER,'') = r.IC_LOT_NUMBER;

            -- 3) insert what does not exist yet
            INSERT INTO BIN_LOCATION_DETAILS
            (COMPANY_CODE, WAREHOUSE, BIN_LOCATION, PART_CODE, MH_NUMBER, PHYS_COUNT_NUMBER, COUNT_SEQ_NUMBER,
             LAST_COUNT_DATE, CUBIC_SIZE, WEIGHT_GROSS, LAST_MODIFIED_DATE, RECEIVED_DATE, BEST_BEFORE_DATE,
             SYSTEM_DATE, BATCH_DATE, MH_UNIT, MH_CONVERSION_FACTOR, USERNAME, IC_LOT_NUMBER, QTY_IN_BIN,
             IC_LOT_SEQUENCE, IC_LAST_SPOT_COUNT_DATE, IC_LAST_CYCLE_COUNT_DATE, IC_LAST_PHYSICAL_COUNT_DATE)
            SELECT r.COMPANY_CODE, r.WAREHOUSE, r.BIN_LOCATION, r.PART_CODE, 0, 0, 0,
                   '1858-11-17', @NewVol, @NewWt, GETDATE(),
                   ISNULL(PB.RECEIVED_DATE, ''),
                   CASE r.CAT WHEN 'SN' THEN ISNULL(PB.BEST_BEFORE_DATE, '1858-11-17')
                              WHEN 'SP' THEN ISNULL(PB.BEST_BEFORE_DATE, '')
                              ELSE PB.BEST_BEFORE_DATE END,
                   GETDATE(), ISNULL(PB.BATCH_DATE, ''), '', @BinQty, '', r.IC_LOT_NUMBER, @BinQty,
                   0, '', '', ''
            FROM #R r
            OUTER APPLY (SELECT MIN(B.RECEIVED_DATE) AS RECEIVED_DATE, MIN(B.BEST_BEFORE_DATE) AS BEST_BEFORE_DATE,
                                MIN(B.BATCH_DATE) AS BATCH_DATE
                         FROM PART_BATCHES B
                         WHERE B.COMPANY_CODE = r.COMPANY_CODE AND B.WAREHOUSE = r.WAREHOUSE
                           AND B.PART_CODE = r.PART_CODE AND B.IC_LOT_NUMBER = r.IC_LOT_NUMBER) PB
            WHERE NOT EXISTS (SELECT 1 FROM BIN_LOCATION_DETAILS D
                              WHERE D.COMPANY_CODE = r.COMPANY_CODE AND D.WAREHOUSE = r.WAREHOUSE
                                AND D.BIN_LOCATION = r.BIN_LOCATION AND D.PART_CODE = r.PART_CODE
                                AND ISNULL(D.IC_LOT_NUMBER,'') = r.IC_LOT_NUMBER);
            
            -- 4) remember the keys created in this run (rolled back together with the record)
            INSERT INTO #RUN_ROWS (TBL, KEYTEXT)
            SELECT N'BIN_LOCATION_DETAILS', CONCAT(r.COMPANY_CODE,'|',r.WAREHOUSE,'|',r.BIN_LOCATION,'|',r.PART_CODE,'|',r.IC_LOT_NUMBER)
            FROM #R r
            WHERE NOT EXISTS (SELECT 1 FROM #RUN_ROWS RR WHERE RR.TBL = N'BIN_LOCATION_DETAILS' AND RR.KEYTEXT = CONCAT(r.COMPANY_CODE,'|',r.WAREHOUSE,'|',r.BIN_LOCATION,'|',r.PART_CODE,'|',r.IC_LOT_NUMBER));
            INSERT INTO @Steps (TBL) VALUES (N'BIN_LOCATION_DETAILS');
        END;

        -- ---- QUALITY DOCUMENTS (QC / QR / CQC only) --------------------------
        IF @NeedQuality = 1
        BEGIN
            SET @Step = N'IC_QUALITY_DOCS';
            SELECT @Q_COMPANY_CODE = CONVERT(VARCHAR(50), COMPANY_CODE),
                   @Q_STATUS_CODE  = CONVERT(VARCHAR(10), IC_STATUS_CODE),
                   @Q_PART_CODE    = CONVERT(VARCHAR(100), PART_CODE),
                   @Q_LOT_NUMBER   = CONVERT(VARCHAR(100), IC_LOT_NUMBER),
                   @Q_PLATE_ID     = CONVERT(VARCHAR(30), DC_LICENSE_PLATE_ID)
            FROM #R;

            -- ORIGINAL_DOCUMENT_NUMBER / LINE were assigned at the start of this record's transaction (step "TRANSACTION NUMBER")
            IF @Q_ORIG_DOC_NBR IS NULL OR @Q_ORIG_DOC_LINE IS NULL
                THROW 51033, 'ORIGINAL_DOCUMENT_NUMBER / ORIGINAL_DOCUMENT_LINE were not assigned for this record.', 1;
            SET @Q_HDR_DOC_LINE = @Q_ORIG_DOC_LINE;   -- header, plate line, plate line detail: same transaction number / line
            SET @Q_ORIG_DOC_SEQ = 0;

            -- ROSS way: every LPN line gets its OWN quality doc (QUALITY_DOC_NBR) with one quality doc line, so
            -- IC_QUALITY_DOCS / IC_QUALITY_DOC_LINES map 1 : 1 to DC_LICENSE_PLATE_LINES / _LINE_DETAILS.
            SET @Q_DOC_NBR = NULL;
            SET @Q_NEW_DOC = 1;

            IF @Q_NEW_DOC = 1
            BEGIN
                -- ROSS GET_NEW_NBR numbering (unchanged); counter bump is rolled back with the record on failure
                SET @Q_TTYPE = @Q_STATUS_CODE;
                SET @Q_ATTEMPTS = 0;
                SET @Q_CANDIDATE = NULL;

                WHILE @Q_CANDIDATE IS NULL
                BEGIN
                    SET @Q_ATTEMPTS += 1;
                    IF @Q_ATTEMPTS > 1000
                        THROW 51001, 'Unable to find an unused ROSS quality document number after 1000 attempts.', 1;

                    SET @Q_COUNTER = NULL;
                    SET @Q_MANUAL_FLAG = NULL;

                    SELECT @Q_COUNTER = TRY_CONVERT(BIGINT, TRANSACTION_NUMBER),
                           @Q_MANUAL_FLAG = UPPER(LTRIM(RTRIM(CONVERT(VARCHAR(20), MANUAL_NUMBER))))
                    FROM IC_TRANSACTION_TYPES WITH (UPDLOCK, HOLDLOCK)
                    WHERE COMPANY_CODE = @Q_COMPANY_CODE
                      AND WAREHOUSE = @Q_ALL_WAREHOUSES
                      AND TRANSACTION_TYPE = @Q_TTYPE;

                    SET @Q_ROW_COUNT = @@ROWCOUNT;
                    IF @Q_ROW_COUNT <> 1
                        THROW 51002, 'Expected exactly one IC_TRANSACTION_TYPES row for company, all-warehouses value, and QC/QR transaction type. Verify @Q_ALL_WAREHOUSES and the counter setup.', 1;
                    IF @Q_COUNTER IS NULL
                        THROW 51003, 'IC_TRANSACTION_TYPES.TRANSACTION_NUMBER is not a valid integer.', 1;
                    IF @Q_MANUAL_FLAG IS NULL OR @Q_MANUAL_FLAG NOT IN ('N', 'NO', '0', 'FALSE', '#NO')
                        THROW 51004, 'The selected IC_TRANSACTION_TYPES row is marked manual or has an unrecognized MANUAL_NUMBER value. Automatic SQL numbering was stopped.', 1;

                    SET @Q_CANDIDATE = CONCAT(@Q_SOURCE_MODULE, CONVERT(VARCHAR(30), @Q_COUNTER));

                    UPDATE IC_TRANSACTION_TYPES
                    SET TRANSACTION_NUMBER = @Q_COUNTER + 1
                    WHERE COMPANY_CODE = @Q_COMPANY_CODE
                      AND WAREHOUSE = @Q_ALL_WAREHOUSES
                      AND TRANSACTION_TYPE = @Q_TTYPE;
                    IF @@ROWCOUNT <> 1
                        THROW 51005, 'Failed to increment exactly one IC_TRANSACTION_TYPES counter row.', 1;

                    IF EXISTS (SELECT 1 FROM IC_QUALITY_DOCS WITH (UPDLOCK, HOLDLOCK)
                               WHERE COMPANY_CODE = @Q_COMPANY_CODE
                                 AND IC_STATUS_CODE = @Q_STATUS_CODE
                                 AND QUALITY_DOC_NBR = @Q_CANDIDATE)
                        SET @Q_CANDIDATE = NULL;   -- retry with the next counter value
                END;

                SET @Q_DOC_NBR = @Q_CANDIDATE;
                INSERT INTO #QDOC_MAP (COMPANY_CODE, PART_CODE, IC_LOT_NUMBER, IC_STATUS_CODE, QUALITY_DOC_NBR)
                VALUES (@Q_COMPANY_CODE, @Q_PART_CODE, @Q_LOT_NUMBER, @Q_STATUS_CODE, @Q_DOC_NBR);
            END;

            -- one quality doc line (line 1) per quality doc: this record's own warehouse + bin
            SET @Q_LINE_NBR  = 1;
            SET @Q_NEW_LINE  = 1;
            SET @Q_FIRST_LINE = 1;
            INSERT INTO #QLINE_MAP (COMPANY_CODE, QUALITY_DOC_NBR, WAREHOUSE, BIN_LOCATION, QUALITY_DOC_LINE_NBR)
            SELECT r.COMPANY_CODE, @Q_DOC_NBR, r.WAREHOUSE, r.BIN_LOCATION, @Q_LINE_NBR FROM #R r;


            IF EXISTS (SELECT 1 FROM #R WHERE NULLIF(LTRIM(RTRIM(DIVISION)), '') IS NULL)
                THROW 51032, 'DIVISION is blank or missing in WAREHOUSE_CONTROLS for this warehouse.', 1;

            -- ---- DC_LICENSE_PLATE_LINE_DETAILS (+ link back to DC_LICENSE_PLATE_LINES) ----
            SET @Step = N'DC_LICENSE_PLATE_LINE_DETAILS';
            INSERT INTO DC_LICENSE_PLATE_LINE_DETAILS
            (COMPANY_CODE, DC_LICENSE_PLATE_ID, DC_LICENSE_PLATE_LINE, ORIG_SOURCE_MODULE, ORIGINAL_DOCUMENT_NUMBER,
             ORIGINAL_DOCUMENT_LINE, ORIGINAL_DOCUMENT_SEQUENCE, PART_CODE, IC_LOT_NUMBER, IC_STATUS_CODE,
             QUANTITY_1, UOM_1, QUANTITY_2, UOM_2, FACTORY)
            SELECT r.COMPANY_CODE, r.DC_LICENSE_PLATE_ID, r.DC_LICENSE_PLATE_LINE, @Q_SOURCE_MODULE,
                   @Q_ORIG_DOC_NBR,
                   @Q_ORIG_DOC_LINE, @Q_ORIG_DOC_SEQ, r.PART_CODE, r.IC_LOT_NUMBER, r.IC_STATUS_CODE,
                   ISNULL(r.QTY_1, 0), ISNULL(r.UOM_1, ''), ISNULL(r.QTY_2, 0), ISNULL(r.UOM_2, ''), ''
            FROM #R r;

            UPDATE DCL
            SET DCL.ORIG_SOURCE_MODULE         = @Q_SOURCE_MODULE,
                DCL.ORIGINAL_DOCUMENT_NUMBER   = @Q_ORIG_DOC_NBR,
                DCL.ORIGINAL_DOCUMENT_LINE     = @Q_ORIG_DOC_LINE,
                DCL.ORIGINAL_DOCUMENT_SEQUENCE = @Q_ORIG_DOC_SEQ
            FROM DC_LICENSE_PLATE_LINES DCL
            JOIN #R r ON r.COMPANY_CODE = DCL.COMPANY_CODE AND r.DC_LICENSE_PLATE_ID = DCL.DC_LICENSE_PLATE_ID
                     AND r.DC_LICENSE_PLATE_LINE = DCL.DC_LICENSE_PLATE_LINE;
            INSERT INTO @Steps (TBL) VALUES (N'DC_LICENSE_PLATE_LINE_DETAILS');

            -- ---- IC_QUALITY_DOCS (header, once per doc) --------------------------
            SET @Step = N'IC_QUALITY_DOCS';
            IF @Q_NEW_DOC = 1
                INSERT INTO IC_QUALITY_DOCS
                (COMPANY_CODE, QUALITY_DOC_NBR, SOURCE_MODULE, IC_STATUS_CODE, SYSTEM_DATE, USERNAME, DIVISION,
                 FACTORY, ORIGINAL_DOCUMENT_NUMBER, ORIGINAL_DOCUMENT_LINE, ORIGINAL_DOCUMENT_SEQUENCE,
                 SYS_CURRENCY_RATE,SYS_CURRENCY_CODE, MOVEMENT_CODE, COST_CENTER, PART_CODE, IC_LOT_NUMBER, IC_LOT_SEQUENCE,
                 IC_PACK_OR_CAP_UNIT, IC_NOT_CAP_UNIT, IC_CAP_IF_PACKED_UNIT, QUALITY_CODE, STATUS_FLAG,
                 SYS_CURRENCY_RATIO_INDIC, QC_RESULTS_STATUS, PM_EXEC_APPROVAL_STATUS, PM_MFG_APPROVAL_STATUS,
                 PM_SHIP_APPROVAL_STATUS, RCS_CONVERSION_STATUS, ATP_STATUS_START_DATE)
                SELECT r.COMPANY_CODE, @Q_DOC_NBR, @Q_SOURCE_MODULE, r.IC_STATUS_CODE, GETDATE(), '', r.DIVISION,
                       '', '', '', 0,
                       1,'USD', @Q_MOVE, '', r.PART_CODE, r.IC_LOT_NUMBER, 0,
                       ISNULL(r.UOM_1, ''), '', '', '', '',
                       'M', '', '', '',
                       '', '', GETDATE()
                FROM #R r;

            -- header reference = the same pre-populated number / line / sequence the plate tables receive
            UPDATE QD
            SET QD.ORIGINAL_DOCUMENT_NUMBER   = @Q_ORIG_DOC_NBR,
                QD.ORIGINAL_DOCUMENT_LINE     = @Q_HDR_DOC_LINE,
                QD.ORIGINAL_DOCUMENT_SEQUENCE = @Q_ORIG_DOC_SEQ,
                QD.MOVEMENT_CODE              = @Q_MOVE      -- BGNQC / BGNQR, same movement code as the plate line / history
            FROM IC_QUALITY_DOCS QD
            WHERE QD.COMPANY_CODE = @Q_COMPANY_CODE
              AND QD.QUALITY_DOC_NBR = @Q_DOC_NBR
              AND QD.IC_STATUS_CODE = @Q_STATUS_CODE;
            INSERT INTO @Steps (TBL) VALUES (N'IC_QUALITY_DOCS');

            -- ---- IC_QUALITY_DOC_LINES (new line, or add to the lot's existing line) ----
            SET @Step = N'IC_QUALITY_DOC_LINES';
            IF @Q_NEW_LINE = 1
                INSERT INTO IC_QUALITY_DOC_LINES
                (COMPANY_CODE, QUALITY_DOC_NBR, QUALITY_DOC_LINE_NBR, SOURCE_MODULE, IC_STATUS_CODE, BIN_LOCATION,
                 MH_NUMBER, LINE_TYPE, RECEIVED_DETAIL_DESCRIPTION, QUALITY_DOC_RECORD_TYPE,
                 ORIGINAL_PACK_OR_CAP_QTY, ORIGINAL_NOT_CAP_QTY, ORIGINAL_CAP_IF_PACKED_QTY,
                 CURRENT_PACK_OR_CAP_QTY, CURRENT_NOT_CAP_QTY, CURRENT_CAP_IF_PACKED_QTY,
                 WAREHOUSE, UNIT_COST, GEM_TRANSACTION_ID)
                SELECT r.COMPANY_CODE, @Q_DOC_NBR, @Q_LINE_NBR, @Q_SOURCE_MODULE, r.IC_STATUS_CODE, r.BIN_LOCATION,
                       0, @Q_LINE_TYPE, '', @Q_RECORD_TYPE,
                       ISNULL(r.QTY_1, 0), 0, ISNULL(r.INV_QTY, 0),
                       ISNULL(r.QTY_1, 0), 0, ISNULL(r.INV_QTY, 0),
                       r.WAREHOUSE, r.UNIT_COST, 0
                FROM #R r;
            ELSE
                UPDATE L
                SET L.ORIGINAL_PACK_OR_CAP_QTY    = L.ORIGINAL_PACK_OR_CAP_QTY    + ISNULL(r.QTY_1, 0),
                    L.ORIGINAL_CAP_IF_PACKED_QTY  = L.ORIGINAL_CAP_IF_PACKED_QTY  + ISNULL(r.INV_QTY, 0),
                    L.CURRENT_PACK_OR_CAP_QTY     = L.CURRENT_PACK_OR_CAP_QTY     + ISNULL(r.QTY_1, 0),
                    L.CURRENT_CAP_IF_PACKED_QTY   = L.CURRENT_CAP_IF_PACKED_QTY   + ISNULL(r.INV_QTY, 0)
                FROM IC_QUALITY_DOC_LINES L CROSS JOIN #R r
                WHERE L.COMPANY_CODE = @Q_COMPANY_CODE AND L.QUALITY_DOC_NBR = @Q_DOC_NBR
                  AND L.QUALITY_DOC_LINE_NBR = @Q_LINE_NBR;
            INSERT INTO @Steps (TBL) VALUES (N'IC_QUALITY_DOC_LINES');

            -- ---- IC_QUALITY_DOC_LINE_DETAILS ---------------------------------------
            SET @Step = N'IC_QUALITY_DOC_LINE_DETAILS';
            IF @Q_NEW_LINE = 1
                INSERT INTO IC_QUALITY_DOC_LINE_DETAILS
                (COMPANY_CODE, QUALITY_DOC_NBR, QUALITY_DOC_LINE_NBR, SOURCE_MODULE, IC_STATUS_CODE, SYSTEM_DATE,
                 USERNAME, IC_QUALITY_ADJ_TYPE, IC_PACK_OR_CAP_QTY, IC_NOT_CAP_QTY, IC_CAP_IF_PACKED_QTY, UNIT_COST,
                 NEW_WAREHOUSE, NEW_QUALITY_DOC_NBR, NEW_QUALITY_DOC_LINE_NBR, NEW_LOT_NUMBER, GEM_TRANSACTION_ID,
                 DOCUMENT_LINE_NUMBER, DOCUMENT_REF)
                SELECT r.COMPANY_CODE, @Q_DOC_NBR, @Q_LINE_NBR, @Q_SOURCE_MODULE, r.IC_STATUS_CODE, GETDATE(),
                       '', @Q_ADJ_TYPE, ISNULL(r.QTY_1, 0), 0, ISNULL(r.INV_QTY, 0), r.UNIT_COST,
                       '', 0, 0, '', 0,
                       0, ''
                FROM #R r;
            ELSE
                UPDATE LD
                SET LD.IC_PACK_OR_CAP_QTY     = LD.IC_PACK_OR_CAP_QTY     + ISNULL(r.QTY_1, 0),
                    LD.IC_CAP_IF_PACKED_QTY   = LD.IC_CAP_IF_PACKED_QTY   + ISNULL(r.INV_QTY, 0)
                FROM IC_QUALITY_DOC_LINE_DETAILS LD CROSS JOIN #R r
                WHERE LD.COMPANY_CODE = @Q_COMPANY_CODE AND LD.QUALITY_DOC_NBR = @Q_DOC_NBR
                  AND LD.QUALITY_DOC_LINE_NBR = @Q_LINE_NBR;
            INSERT INTO @Steps (TBL) VALUES (N'IC_QUALITY_DOC_LINE_DETAILS');
        END;

        -- ---- FINAL STATUS VALIDATION ------------------------------------------------
        -- Every table marked PENDING for this record must (a) have completed its step and
        -- (b) really have the row(s) in place. Only then may the record be marked 'P'.
        SET @Step = N'VALIDATION';
        INSERT INTO @Chk (TBL, FOUND)
        SELECT N'DC_LICENSE_PLATES', CASE WHEN EXISTS (SELECT 1 FROM DC_LICENSE_PLATES T JOIN #R r
                   ON T.COMPANY_CODE = r.COMPANY_CODE AND T.DC_LICENSE_PLATE_ID = r.DC_LICENSE_PLATE_ID
                  AND T.WAREHOUSE = r.WAREHOUSE) THEN 1 ELSE 0 END
        UNION ALL
        SELECT N'DC_LICENSE_PLATE_LINES', CASE WHEN EXISTS (SELECT 1 FROM DC_LICENSE_PLATE_LINES T JOIN #R r
                   ON T.COMPANY_CODE = r.COMPANY_CODE AND T.DC_LICENSE_PLATE_ID = r.DC_LICENSE_PLATE_ID
                  AND T.DC_LICENSE_PLATE_LINE = r.DC_LICENSE_PLATE_LINE) THEN 1 ELSE 0 END
        UNION ALL
        SELECT N'IC_BIN_DETAIL_STATUS', CASE WHEN EXISTS (SELECT 1 FROM #RU) AND NOT EXISTS (
                   SELECT 1 FROM #RU X WHERE NOT EXISTS (SELECT 1 FROM IC_BIN_DETAIL_STATUS T JOIN #R r
                       ON T.COMPANY_CODE = r.COMPANY_CODE AND T.WAREHOUSE = r.WAREHOUSE AND T.BIN_LOCATION = r.BIN_LOCATION
                      AND T.PART_CODE = r.PART_CODE AND ISNULL(T.IC_LOT_NUMBER,'') = r.IC_LOT_NUMBER
                      AND T.IC_LOT_SEQUENCE = 0 AND T.IC_STATUS_CODE = r.IC_STATUS_CODE
                      WHERE T.UNIT_OF_MEASURE = X.UOM AND T.IC_PRODUCT_UOM_TYPE = X.UOM_TYPE)) THEN 1 ELSE 0 END
        UNION ALL
        SELECT N'IC_LOT_STATUS', CASE WHEN EXISTS (SELECT 1 FROM #RU) AND NOT EXISTS (
                   SELECT 1 FROM #RU X WHERE NOT EXISTS (SELECT 1 FROM IC_LOT_STATUS T JOIN #R r
                       ON T.COMPANY_CODE = r.COMPANY_CODE AND T.WAREHOUSE = r.WAREHOUSE AND T.PART_CODE = r.PART_CODE
                      AND T.IC_LOT_NUMBER = r.IC_LOT_NUMBER AND T.IC_STATUS_CODE = r.IC_STATUS_CODE AND T.IC_LOT_SEQUENCE = 0
                      WHERE T.UNIT_OF_MEASURE = X.UOM AND T.IC_PRODUCT_UOM_TYPE = X.UOM_TYPE)) THEN 1 ELSE 0 END
        UNION ALL
        SELECT N'IC_PRODUCT_STATUS', CASE WHEN EXISTS (SELECT 1 FROM #PS_BEFORE)
                   AND (SELECT COUNT(*) FROM #PS_BEFORE) = (SELECT COUNT(*) FROM #RU)
                   AND NOT EXISTS (
                   -- FIX 2: quantity-aware check: new qty = old qty + record qty (= record qty for a new row)
                   SELECT 1 FROM #PS_BEFORE B CROSS JOIN #R r
                   LEFT JOIN IC_PRODUCT_STATUS T
                          ON T.COMPANY_CODE = r.COMPANY_CODE AND T.WAREHOUSE = r.WAREHOUSE AND T.PART_CODE = r.PART_CODE
                         AND T.IC_STATUS_CODE = r.IC_STATUS_CODE
                         AND T.UNIT_OF_MEASURE = B.UOM AND T.IC_PRODUCT_UOM_TYPE = B.UOM_TYPE
                   WHERE T.IC_QUANTITY IS NULL
                      OR ABS(T.IC_QUANTITY - (ISNULL(B.OLD_QTY, 0) + B.REC_QTY)) > @QtyTol)
                   -- a record that is not QOH must have left a QOH row (qty untouched, 0 if new) for every UOM row
                   AND NOT EXISTS (
                   SELECT 1 FROM #R r3 CROSS JOIN #RU X3
                   WHERE UPPER(LTRIM(RTRIM(r3.IC_STATUS_CODE))) <> UPPER(@Q_QOH_STATUS)
                     AND NOT EXISTS (SELECT 1 FROM IC_PRODUCT_STATUS Q
                                     WHERE Q.COMPANY_CODE = r3.COMPANY_CODE AND Q.WAREHOUSE = r3.WAREHOUSE
                                       AND Q.PART_CODE = r3.PART_CODE AND Q.IC_STATUS_CODE = @Q_QOH_STATUS
                                       AND Q.UNIT_OF_MEASURE = X3.UOM AND Q.IC_PRODUCT_UOM_TYPE = X3.UOM_TYPE))
                   THEN 1 ELSE 0 END
        UNION ALL
        SELECT N'PART_BATCHES', CASE WHEN EXISTS (SELECT 1 FROM PART_BATCHES T JOIN #R r
                   ON T.COMPANY_CODE = r.COMPANY_CODE AND T.PART_CODE = r.PART_CODE AND T.WAREHOUSE = r.WAREHOUSE
                  AND T.IC_LOT_NUMBER = r.IC_LOT_NUMBER) THEN 1 ELSE 0 END
        UNION ALL
        SELECT N'BIN_LOCATION_DETAILS', CASE WHEN EXISTS (SELECT 1 FROM BIN_LOCATION_DETAILS T JOIN #R r
                   ON T.COMPANY_CODE = r.COMPANY_CODE AND T.WAREHOUSE = r.WAREHOUSE AND T.BIN_LOCATION = r.BIN_LOCATION
                  AND T.PART_CODE = r.PART_CODE AND ISNULL(T.IC_LOT_NUMBER,'') = r.IC_LOT_NUMBER) THEN 1 ELSE 0 END
        UNION ALL
        SELECT N'DC_LICENSE_PLATE_LINE_DETAILS', CASE WHEN EXISTS (SELECT 1 FROM DC_LICENSE_PLATE_LINE_DETAILS T JOIN #R r
                   ON T.COMPANY_CODE = r.COMPANY_CODE AND T.DC_LICENSE_PLATE_ID = r.DC_LICENSE_PLATE_ID
                  AND T.DC_LICENSE_PLATE_LINE = r.DC_LICENSE_PLATE_LINE) THEN 1 ELSE 0 END
        UNION ALL
        SELECT N'IC_QUALITY_DOCS', CASE WHEN EXISTS (SELECT 1 FROM IC_QUALITY_DOCS T
                   WHERE T.COMPANY_CODE = @Q_COMPANY_CODE AND T.QUALITY_DOC_NBR = @Q_DOC_NBR
                     AND T.IC_STATUS_CODE = @Q_STATUS_CODE) THEN 1 ELSE 0 END
        UNION ALL
        SELECT N'IC_QUALITY_DOC_LINES', CASE WHEN EXISTS (SELECT 1 FROM IC_QUALITY_DOC_LINES T
                   WHERE T.COMPANY_CODE = @Q_COMPANY_CODE AND T.QUALITY_DOC_NBR = @Q_DOC_NBR
                     AND T.QUALITY_DOC_LINE_NBR = @Q_LINE_NBR) THEN 1 ELSE 0 END
        UNION ALL
        SELECT N'IC_QUALITY_DOC_LINE_DETAILS', CASE WHEN EXISTS (SELECT 1 FROM IC_QUALITY_DOC_LINE_DETAILS T
                   WHERE T.COMPANY_CODE = @Q_COMPANY_CODE AND T.QUALITY_DOC_NBR = @Q_DOC_NBR
                     AND T.QUALITY_DOC_LINE_NBR = @Q_LINE_NBR) THEN 1 ELSE 0 END;

        SET @Bad = NULL;
        SELECT TOP (1) @Bad = V.TBL
        FROM #LOAD_TRACK T
        JOIN #R r ON r.GEM_DBKEY = T.GEM_DBKEY
        CROSS APPLY (VALUES
                    ('DC_LICENSE_PLATES', T.DC_LICENSE_PLATES),
                    ('DC_LICENSE_PLATE_LINES', T.DC_LICENSE_PLATE_LINES),
                    ('IC_BIN_DETAIL_STATUS', T.IC_BIN_DETAIL_STATUS),
                    ('IC_LOT_STATUS', T.IC_LOT_STATUS),
                    ('IC_PRODUCT_STATUS', T.IC_PRODUCT_STATUS),
                    ('PART_BATCHES', T.PART_BATCHES),
                    ('BIN_LOCATION_DETAILS', T.BIN_LOCATION_DETAILS),
                    ('DC_LICENSE_PLATE_LINE_DETAILS', T.DC_LICENSE_PLATE_LINE_DETAILS),
                    ('IC_QUALITY_DOCS', T.IC_QUALITY_DOCS),
                    ('IC_QUALITY_DOC_LINES', T.IC_QUALITY_DOC_LINES),
                    ('IC_QUALITY_DOC_LINE_DETAILS', T.IC_QUALITY_DOC_LINE_DETAILS)
                    ) V (TBL, ST)
        WHERE V.ST = 'PENDING'
          AND (NOT EXISTS (SELECT 1 FROM @Steps S WHERE S.TBL = V.TBL)
               OR NOT EXISTS (SELECT 1 FROM @Chk C WHERE C.TBL = V.TBL AND C.FOUND = 1));

        IF @Bad IS NOT NULL
        BEGIN
            SET @Step = @Bad;
            SET @VMsg = N'Final validation failed: record was not confirmed in required table ' + @Bad;
            THROW 51020, @VMsg, 1;
        END;

        -- ---- FIX 1: ORIGINAL_DOCUMENT_* must be identical in all three tables for this record ----
        -- (exact comparison of the stored value as text, so a padding / blank-vs-0 / varchar-vs-int difference fails too)
        IF @NeedQuality = 1
        BEGIN
            SET @Bad = NULL;
            SELECT TOP (1) @Bad = Z.TBL
            FROM (
                SELECT 1 AS ORD, N'DC_LICENSE_PLATE_LINE_DETAILS' AS TBL
                WHERE NOT EXISTS (SELECT 1 FROM DC_LICENSE_PLATE_LINE_DETAILS T JOIN #R r
                           ON T.COMPANY_CODE = r.COMPANY_CODE AND T.DC_LICENSE_PLATE_ID = r.DC_LICENSE_PLATE_ID
                          AND T.DC_LICENSE_PLATE_LINE = r.DC_LICENSE_PLATE_LINE
                          WHERE CONVERT(VARCHAR(30), T.ORIG_SOURCE_MODULE)         = @Q_SOURCE_MODULE
                            AND CONVERT(VARCHAR(30), T.ORIGINAL_DOCUMENT_NUMBER)   = @Q_ORIG_DOC_NBR
                            AND CONVERT(VARCHAR(30), T.ORIGINAL_DOCUMENT_LINE)     = @Q_ORIG_DOC_LINE
                            AND CONVERT(VARCHAR(30), T.ORIGINAL_DOCUMENT_SEQUENCE) = CONVERT(VARCHAR(30), @Q_ORIG_DOC_SEQ))
                UNION ALL
                SELECT 2, N'DC_LICENSE_PLATE_LINES'
                WHERE NOT EXISTS (SELECT 1 FROM DC_LICENSE_PLATE_LINES T JOIN #R r
                           ON T.COMPANY_CODE = r.COMPANY_CODE AND T.DC_LICENSE_PLATE_ID = r.DC_LICENSE_PLATE_ID
                          AND T.DC_LICENSE_PLATE_LINE = r.DC_LICENSE_PLATE_LINE
                          WHERE CONVERT(VARCHAR(30), T.ORIG_SOURCE_MODULE)         = @Q_SOURCE_MODULE
                            AND CONVERT(VARCHAR(30), T.ORIGINAL_DOCUMENT_NUMBER)   = @Q_ORIG_DOC_NBR
                            AND CONVERT(VARCHAR(30), T.ORIGINAL_DOCUMENT_LINE)     = @Q_ORIG_DOC_LINE
                            AND CONVERT(VARCHAR(30), T.ORIGINAL_DOCUMENT_SEQUENCE) = CONVERT(VARCHAR(30), @Q_ORIG_DOC_SEQ))
                UNION ALL
                SELECT 3, N'IC_QUALITY_DOCS'
                WHERE NOT EXISTS (SELECT 1 FROM IC_QUALITY_DOCS T
                          WHERE T.COMPANY_CODE = @Q_COMPANY_CODE AND T.QUALITY_DOC_NBR = @Q_DOC_NBR
                            AND T.IC_STATUS_CODE = @Q_STATUS_CODE
                            AND CONVERT(VARCHAR(30), T.ORIGINAL_DOCUMENT_NUMBER)   = @Q_ORIG_DOC_NBR
                            AND CONVERT(VARCHAR(30), T.ORIGINAL_DOCUMENT_LINE)     = @Q_HDR_DOC_LINE
                            AND CONVERT(VARCHAR(30), T.ORIGINAL_DOCUMENT_SEQUENCE) = CONVERT(VARCHAR(30), @Q_ORIG_DOC_SEQ))
                UNION ALL
                SELECT 4, N'IC_QUALITY_DOC_LINES'
                WHERE NOT EXISTS (SELECT 1 FROM IC_QUALITY_DOC_LINES T
                          WHERE T.COMPANY_CODE = @Q_COMPANY_CODE AND T.QUALITY_DOC_NBR = @Q_DOC_NBR
                            AND T.QUALITY_DOC_LINE_NBR = @Q_LINE_NBR)
            ) Z
            ORDER BY Z.ORD;

            IF @Bad IS NOT NULL
            BEGIN
                SET @Step = @Bad;
                SET @VMsg = CONCAT(N'ORIGINAL_DOCUMENT_* consistency check failed: ', @Bad,
                                   N' does not hold the expected number/line/sequence (',
                                   @Q_ORIG_DOC_NBR, N' / ', @Q_ORIG_DOC_LINE, N' / ', CONVERT(VARCHAR(30), @Q_ORIG_DOC_SEQ),
                                   N') shared by IC_QUALITY_DOCS, DC_LICENSE_PLATE_LINES and DC_LICENSE_PLATE_LINE_DETAILS');
                THROW 51022, @VMsg, 1;
            END;
        END;

        -- ---- FIX 2 (extra check): the same amount must have been added to IC_BIN_DETAIL_STATUS and IC_LOT_STATUS ----
        SET @Bad = NULL;
        SELECT TOP (1) @Bad = Z.TBL
        FROM (
            SELECT B.TBL
            FROM #BL_BEFORE B CROSS JOIN #R r
            LEFT JOIN IC_BIN_DETAIL_STATUS T
                   ON T.COMPANY_CODE = r.COMPANY_CODE AND T.WAREHOUSE = r.WAREHOUSE
                  AND T.BIN_LOCATION = r.BIN_LOCATION AND T.PART_CODE = r.PART_CODE
                  AND ISNULL(T.IC_LOT_NUMBER,'') = r.IC_LOT_NUMBER AND T.IC_LOT_SEQUENCE = 0
                  AND T.IC_STATUS_CODE = r.IC_STATUS_CODE
                  AND T.UNIT_OF_MEASURE = B.UOM AND T.IC_PRODUCT_UOM_TYPE = B.UOM_TYPE
            WHERE B.TBL = N'IC_BIN_DETAIL_STATUS'
              AND (T.IC_QUANTITY IS NULL OR ABS(T.IC_QUANTITY - (ISNULL(B.OLD_QTY, 0) + B.REC_QTY)) > @QtyTol)
            UNION ALL
            SELECT B.TBL
            FROM #BL_BEFORE B CROSS JOIN #R r
            LEFT JOIN IC_LOT_STATUS T
                   ON T.COMPANY_CODE = r.COMPANY_CODE AND T.WAREHOUSE = r.WAREHOUSE
                  AND T.PART_CODE = r.PART_CODE AND T.IC_LOT_NUMBER = r.IC_LOT_NUMBER
                  AND T.IC_STATUS_CODE = r.IC_STATUS_CODE AND T.IC_LOT_SEQUENCE = 0
                  AND T.UNIT_OF_MEASURE = B.UOM AND T.IC_PRODUCT_UOM_TYPE = B.UOM_TYPE
            WHERE B.TBL = N'IC_LOT_STATUS'
              AND (T.IC_QUANTITY IS NULL OR ABS(T.IC_QUANTITY - (ISNULL(B.OLD_QTY, 0) + B.REC_QTY)) > @QtyTol)
        ) Z;

        IF @Bad IS NOT NULL
        BEGIN
            SET @Step = @Bad;
            SET @VMsg = CONCAT(N'Quantity check failed: ', @Bad,
                               N' did not increase by the record quantity, which IC_PRODUCT_STATUS received');
            THROW 51023, @VMsg, 1;
        END;

        -- ---- all required tables confirmed: mark the source record populated -------
        SET @Step = N'KAS_DC_LOADS';
        UPDATE K
        SET K.STATUS_FLAG = 'P', K.RS_MESSAGE_TEXT = 'Populated'
        FROM KAS_DC_LOADS K JOIN #R r ON r.GEM_DBKEY = K.GEM_DBKEY
        WHERE K.STATUS_FLAG = 'V';
        IF @@ROWCOUNT <> 1
            THROW 51021, 'Source record in KAS_DC_LOADS was not found in status V (changed by another process?).', 1;

        COMMIT TRANSACTION;
        SET @Committed = 1;

        UPDATE T
        SET DC_LICENSE_PLATES = CASE WHEN DC_LICENSE_PLATES = 'PENDING' THEN 'SUCCESS' ELSE DC_LICENSE_PLATES END,
        DC_LICENSE_PLATE_LINES = CASE WHEN DC_LICENSE_PLATE_LINES = 'PENDING' THEN 'SUCCESS' ELSE DC_LICENSE_PLATE_LINES END,
        IC_BIN_DETAIL_STATUS = CASE WHEN IC_BIN_DETAIL_STATUS = 'PENDING' THEN 'SUCCESS' ELSE IC_BIN_DETAIL_STATUS END,
        IC_LOT_STATUS = CASE WHEN IC_LOT_STATUS = 'PENDING' THEN 'SUCCESS' ELSE IC_LOT_STATUS END,
        IC_PRODUCT_STATUS = CASE WHEN IC_PRODUCT_STATUS = 'PENDING' THEN 'SUCCESS' ELSE IC_PRODUCT_STATUS END,
        PART_BATCHES = CASE WHEN PART_BATCHES = 'PENDING' THEN 'SUCCESS' ELSE PART_BATCHES END,
        BIN_LOCATION_DETAILS = CASE WHEN BIN_LOCATION_DETAILS = 'PENDING' THEN 'SUCCESS' ELSE BIN_LOCATION_DETAILS END,
        DC_LICENSE_PLATE_LINE_DETAILS = CASE WHEN DC_LICENSE_PLATE_LINE_DETAILS = 'PENDING' THEN 'SUCCESS' ELSE DC_LICENSE_PLATE_LINE_DETAILS END,
        IC_QUALITY_DOCS = CASE WHEN IC_QUALITY_DOCS = 'PENDING' THEN 'SUCCESS' ELSE IC_QUALITY_DOCS END,
        IC_QUALITY_DOC_LINES = CASE WHEN IC_QUALITY_DOC_LINES = 'PENDING' THEN 'SUCCESS' ELSE IC_QUALITY_DOC_LINES END,
        IC_QUALITY_DOC_LINE_DETAILS = CASE WHEN IC_QUALITY_DOC_LINE_DETAILS = 'PENDING' THEN 'SUCCESS' ELSE IC_QUALITY_DOC_LINE_DETAILS END,
            T.FINAL_STATUS = 'P', T.PROCESSED_AT = SYSDATETIME()
        FROM #LOAD_TRACK T JOIN #R r ON r.GEM_DBKEY = T.GEM_DBKEY;

        -- ---- HISTORY: INV_TRANSACTIONS (header) + INV_TRANSACTION_LINES (line) + INV_TRANSACTION_DETAILS (detail) + IC_MOVEMENTS + DC_LICENSE_PLATE_HISTORY + IC_LOT_TRACE for this record ----------------------
        -- Same rows ROSS writes in IC_S_L_ADD_SUBTRACT_INVENTORY:
        --   header : one row per transaction number (company + movement code + DOC_REFERENCE), shared by several records
        --   line   : one row for this record, SEQUENCE = DC_LICENSE_PLATE_LINES.DOC_LINE under that DOC_REFERENCE
        --   detail : one row for this record, SEQUENCE = DC_LICENSE_PLATE_LINE_DETAILS.DOC_LINE under that DOC_REFERENCE
        -- Movement code: record has an original document -> BGNQR (status QR) / BGNQC, otherwise BGNQOH.
        -- Runs AFTER the inventory COMMIT, in its own transaction + TRY/CATCH: if it fails, only the history rows of
        -- this record are undone; the inventory load stays committed as 'P' and the loop continues with the next record.
        -- Columns not listed keep their table default. Not filled (as in the ROSS code, or engine-set): REQUESTOR_CODE,
        -- SOURCE_REFERENCE, COST_CENTER, DIVISION, GL / transfer accounts, EC / tariff fields, IC_LOT_SEQUENCE,
        -- ORIG_MOVEMENT_CODE / ORIG_DOC_REFERENCE / ORIG_SEQUENCE.
        BEGIN TRY
            SET @HStep = NULL;  SET @HHdrRows = 0;  SET @HLineRows = 0; SET @HDetails = 0; SET @HICMovements = 0; SET @HDCLicensePlateHistory = 0; SET @HLotTrace = 0;
            SET @HNow   = SYSDATETIME();
            SET @HToday = CAST(CAST(SYSDATETIME() AS DATE) AS DATETIME);

            IF OBJECT_ID('tempdb..#H') IS NOT NULL DROP TABLE #H;
            SELECT r.COMPANY_CODE, r.WAREHOUSE, WC.DIVISION, r.PART_CODE, ISNULL(r.BIN_LOCATION, '') AS BIN_LOCATION,
                   r.DC_LICENSE_PLATE_ID, r.DC_LICENSE_PLATE_LINE, r.IC_LOT_NUMBER, r.IC_STATUS_CODE,
                   r.UOM_1, r.UOM_2, r.QTY_1, r.QTY_2, ISNULL(r.UNIT_COST, 0) AS UNIT_COST,
                   CASE WHEN NULLIF(LTRIM(RTRIM(CONVERT(VARCHAR(30), DPL.ORIGINAL_DOCUMENT_NUMBER))), '') IS NULL THEN 'BGNQOH'
                        WHEN UPPER(LTRIM(RTRIM(r.IC_STATUS_CODE))) = 'QR' THEN 'BGNQR'
                        ELSE 'BGNQC' END                       AS MOVEMENT_CODE,
                   CONVERT(VARCHAR(30), DPL.DOC_REFERENCE)     AS DOC_REFERENCE,
                   TRY_CONVERT(INT, DPL.DOC_LINE)              AS SEQ_NO,
                   ISNULL(WC.YEAR, 0)                          AS WH_YEAR,
                   ISNULL(WC.PERIOD, 0)                        AS WH_PERIOD,
                   DCLPN.DC_LICENSE_PLATE_STATUS               AS DC_LICENSE_PLATE_STATUS,
                   ISNULL(K.ORIGINAL_DOCUMENT_NUMBER, '') AS ORIGINAL_DOCUMENT_NUMBER,
                   ISNULL(K.ORIGINAL_DOCUMENT_LINE, '')   AS ORIGINAL_DOCUMENT_LINE,
                   -- transfer cost inputs (see IC_L_GET_TRANSFER_COST)
                   WC.TRANSFER_COST_IN_USE                AS TC_IN_USE,
                   PW.ACTIVATION_STATUS                   AS TC_PW_STATUS,
                   PW.TRANSFER_COST_METHOD_FLAG           AS TC_METHOD,
                   PW.TRANSFER_COST_FIXED_VALUE           AS TC_FIXED,
                   PW.TRANSFER_COST_INCREMENT_VALUE       AS TC_INCREMENT,
                   PW.TRANSFER_COST_MULTIPLIER_VALUE      AS TC_MULTIPLIER,
                   CAST(0 AS DECIMAL(30,10))              AS TRANSFER_COST,
                   CAST(NULL AS VARCHAR(200))             AS TC_ERR
            INTO #H
            FROM #R r
            JOIN DC_LICENSE_PLATE_LINES DPL
                 ON DPL.COMPANY_CODE = r.COMPANY_CODE
                AND DPL.DC_LICENSE_PLATE_ID = r.DC_LICENSE_PLATE_ID
                AND DPL.DC_LICENSE_PLATE_LINE = r.DC_LICENSE_PLATE_LINE
            LEFT JOIN WAREHOUSE_CONTROLS WC 
                 ON WC.COMPANY_CODE = r.COMPANY_CODE AND WC.WAREHOUSE = r.WAREHOUSE
            LEFT JOIN KAS_DC_LOADS K
                ON K.GEM_DBKEY = r.GEM_DBKEY
            LEFT JOIN PRODUCT_WAREHOUSE PW
                ON PW.COMPANY_CODE = r.COMPANY_CODE AND PW.WAREHOUSE = r.WAREHOUSE AND PW.PART_CODE = r.PART_CODE
            LEFT JOIN DC_LICENSE_PLATES DCLPN
                ON DCLPN.COMPANY_CODE = r.COMPANY_CODE
                AND DCLPN.DC_LICENSE_PLATE_ID = r.DC_LICENSE_PLATE_ID
            WHERE NULLIF(LTRIM(RTRIM(CONVERT(VARCHAR(30), DPL.DOC_REFERENCE))), '') IS NOT NULL
              AND TRY_CONVERT(INT, DPL.DOC_LINE) IS NOT NULL;
            SET @HFound = @@ROWCOUNT;

            -- Transfer cost, same rules as IC_L_GET_TRANSFER_COST (unit cost in = H.UNIT_COST):
            --   transfer cost not in use for the warehouse -> TRANSFER_COST = UNIT_COST (no transfer adjustment, delta 0)
            --   FIXED       -> TRANSFER_COST_FIXED_VALUE
            --   INCREMENTAL -> UNIT_COST + TRANSFER_COST_INCREMENT_VALUE
            --   MULTIPLIER  -> ROUND(UNIT_COST * TRANSFER_COST_MULTIPLIER_VALUE, 4)
            --   inactive / missing product warehouse or unknown method -> error (ROSS exits with failure)
            UPDATE #H
            SET TRANSFER_COST =
                    CASE WHEN ISNULL(TC_IN_USE, '') <> @HTcYes   THEN UNIT_COST
                         WHEN TC_METHOD = @HTcFixed              THEN ISNULL(TC_FIXED, 0)
                         WHEN TC_METHOD = @HTcIncremental        THEN UNIT_COST + ISNULL(TC_INCREMENT, 0)
                         WHEN TC_METHOD = @HTcMultiplier         THEN ROUND(UNIT_COST * ISNULL(TC_MULTIPLIER, 0), 4)
                         ELSE UNIT_COST END,
                TC_ERR =
                    CASE WHEN ISNULL(TC_IN_USE, '') <> @HTcYes   THEN NULL
                         WHEN TC_PW_STATUS IS NULL               THEN 'Invalid Part/Warehouse (no PRODUCT_WAREHOUSE row)'
                         WHEN TC_PW_STATUS <> @HTcActive         THEN 'Product Warehouse has not been activated'
                         WHEN ISNULL(TC_METHOD, '') NOT IN (@HTcFixed, @HTcIncremental, @HTcMultiplier)
                                                                 THEN 'Invalid Transfer Cost Method'
                         ELSE NULL END;

            IF EXISTS (SELECT 1 FROM #H WHERE TC_ERR IS NOT NULL)
            BEGIN
                DECLARE @HTcMsg NVARCHAR(400);
                SELECT TOP (1) @HTcMsg = N'Transfer cost: ' + TC_ERR + N' [warehouse ' + WAREHOUSE + N', part ' + PART_CODE + N']'
                FROM #H WHERE TC_ERR IS NOT NULL;
                THROW 51030, @HTcMsg, 1;
            END;

            IF @HFound = 0
            BEGIN
                -- loaded record without a usable transaction number: no history can be written for it
                UPDATE T
                SET INV_TRANSACTIONS = 'NOT_ATTEMPTED', INV_TRANSACTION_LINES = 'NOT_ATTEMPTED', INV_TRANSACTION_DETAILS = 'NOT_ATTEMPTED', IC_MOVEMENTS = 'NOT_ATTEMPTED', DC_LICENSE_PLATE_HISTORY = 'NOT_ATTEMPTED', IC_LOT_TRACE = 'NOT_ATTEMPTED',
                    HIST_ERROR_MESSAGE = N'No history: DOC_REFERENCE is blank or DOC_LINE is not numeric on DC_LICENSE_PLATE_LINES'
                FROM #LOAD_TRACK T JOIN #R r ON r.GEM_DBKEY = T.GEM_DBKEY;
            END
            ELSE
            BEGIN
                BEGIN TRANSACTION;

                SET @HStep = 'INV_TRANSACTIONS';
                INSERT INTO INV_TRANSACTIONS
                    (COMPANY_CODE, DIVISION, MOVEMENT_CODE, DOC_REFERENCE, SYSTEM_DATE, USERNAME,REQUESTOR_CODE, 
                     SOURCE_REFERENCE,TRANSACTION_DESCRIPTION, STATUS_FLAG, MOVEMENT_DATE, REQUIRED_DATE)
                SELECT H.COMPANY_CODE, H.DIVISION, H.MOVEMENT_CODE, H.DOC_REFERENCE, @HNow,
                       LEFT(@HUser, COL_LENGTH('INV_TRANSACTIONS', 'USERNAME')),'','',
                       LEFT(ISNULL(IMC.MOVEMENT_DESCRIPTION, ''), COL_LENGTH('INV_TRANSACTIONS', 'TRANSACTION_DESCRIPTION')),
                       @HNo, @HToday, @HToday
                FROM #H H
                LEFT JOIN INVENTORY_MOVEMENTS_CONTROL IMC
                       ON IMC.COMPANY_CODE = H.COMPANY_CODE AND IMC.MOVEMENT_CODE = H.MOVEMENT_CODE
                WHERE NOT EXISTS (SELECT 1 FROM INV_TRANSACTIONS X
                                  WHERE X.COMPANY_CODE = H.COMPANY_CODE AND X.MOVEMENT_CODE = H.MOVEMENT_CODE
                                    AND X.DOC_REFERENCE = H.DOC_REFERENCE);
                SET @HHdrRows = @@ROWCOUNT;

                SET @HStep = 'INV_TRANSACTION_LINES';
                INSERT INTO INV_TRANSACTION_LINES
                    (COMPANY_CODE, MOVEMENT_CODE, DOC_REFERENCE, SEQUENCE, WAREHOUSE, PART_CODE,
                     REQUIRED_DATE, UNIT_COST, TRANSFER_COST, STATUS_FLAG, PERIOD, YEAR, SYSTEM_DATE, USERNAME,
                     IC_LOT_NUMBER, IC_STATUS_CODE,
                     IC_PACK_OR_CAP_QTY, IC_PACK_OR_CAP_UNIT, IC_NOT_CAP_QTY, IC_NOT_CAP_UNIT)
                SELECT H.COMPANY_CODE, H.MOVEMENT_CODE, H.DOC_REFERENCE, H.SEQ_NO, H.WAREHOUSE, H.PART_CODE,
                       '', H.UNIT_COST, H.TRANSFER_COST, @HNo, H.WH_PERIOD, H.WH_YEAR, @HNow,
                       LEFT(@HUser, COL_LENGTH('INV_TRANSACTION_LINES', 'USERNAME')),
                       H.IC_LOT_NUMBER, H.IC_STATUS_CODE,
                       H.QTY_1, ISNULL(H.UOM_1, ''), H.QTY_2, ISNULL(H.UOM_2, '')
                FROM #H H
                WHERE NOT EXISTS (SELECT 1 FROM INV_TRANSACTION_LINES X
                                  WHERE X.COMPANY_CODE = H.COMPANY_CODE AND X.MOVEMENT_CODE = H.MOVEMENT_CODE
                                    AND X.DOC_REFERENCE = H.DOC_REFERENCE AND X.SEQUENCE = H.SEQ_NO);
                SET @HLineRows = @@ROWCOUNT;

                SET @HStep = 'INV_TRANSACTION_DETAILS';
                INSERT INTO INV_TRANSACTION_DETAILS
                    (COMPANY_CODE, MOVEMENT_CODE, DOC_REFERENCE, SEQUENCE, WAREHOUSE, PART_CODE,BIN_LOCATION,
                     IC_LOT_NUMBER, IC_PACK_OR_CAP_QTY, IC_PACK_OR_CAP_UNIT,
                     IC_NOT_CAP_QTY, IC_NOT_CAP_UNIT)
                SELECT H.COMPANY_CODE, H.MOVEMENT_CODE, H.DOC_REFERENCE, H.SEQ_NO, H.WAREHOUSE, H.PART_CODE,H.BIN_LOCATION,
                       H.IC_LOT_NUMBER, H.QTY_1, ISNULL(H.UOM_1, ''), H.QTY_2, ISNULL(H.UOM_2, '')
                FROM #H H
                WHERE NOT EXISTS (SELECT 1 FROM INV_TRANSACTION_DETAILS X
                                  WHERE X.COMPANY_CODE = H.COMPANY_CODE AND X.MOVEMENT_CODE = H.MOVEMENT_CODE
                                    AND X.DOC_REFERENCE = H.DOC_REFERENCE AND X.SEQUENCE = H.SEQ_NO);
                SET @HDetails = @@ROWCOUNT;

                SET @HStep = 'IC_MOVEMENTS';
                INSERT INTO IC_MOVEMENTS
                    (COMPANY_CODE, MOVEMENT_CODE, DOCUMENT_NUMBER, DOCUMENT_LINE, DOCUMENT_SEQUENCE, WAREHOUSE, PART_CODE, UNIT_OF_MEASURE,
                    SOURCE_MODULE, MOVEMENT_DATE, REQUIRED_DATE, TRANSACTION_DESCRIPTION, UNIT_COST, PERIOD, YEAR, SYSTEM_DATE, USERNAME, 
                    IC_STATUS_CODE, IC_LOT_NUMBER, IC_MOVE_QUANTITY, DIVISION)
                SELECT H.COMPANY_CODE, H.MOVEMENT_CODE, H.DOC_REFERENCE, H.SEQ_NO, 0, H.WAREHOUSE, H.PART_CODE, ISNULL(H.UOM_1, ''),
                       @Q_SOURCE_MODULE, @HToday, @HToday,
                       LEFT(ISNULL(IMC.MOVEMENT_DESCRIPTION, ''), COL_LENGTH('IC_MOVEMENTS', 'TRANSACTION_DESCRIPTION')),
                       H.UNIT_COST, H.WH_PERIOD, H.WH_YEAR, @HNow,
                       LEFT(@HUser, COL_LENGTH('IC_MOVEMENTS', 'USERNAME')), H.IC_STATUS_CODE, H.IC_LOT_NUMBER,
                       H.QTY_1, H.DIVISION
                FROM #H H
                LEFT JOIN INVENTORY_MOVEMENTS_CONTROL IMC
                       ON IMC.COMPANY_CODE = H.COMPANY_CODE AND IMC.MOVEMENT_CODE = H.MOVEMENT_CODE
                WHERE NOT EXISTS (SELECT 1 FROM IC_MOVEMENTS X
                                  WHERE X.COMPANY_CODE = H.COMPANY_CODE AND X.MOVEMENT_CODE = H.MOVEMENT_CODE
                                    AND X.DOCUMENT_NUMBER = H.DOC_REFERENCE AND X.DOCUMENT_SEQUENCE = H.SEQ_NO);
                SET @HICMovements = @@ROWCOUNT;

                SET @HStep = 'DC_LICENSE_PLATE_HISTORY';
                INSERT INTO DC_LICENSE_PLATE_HISTORY
                    (SYS_REVISED_DATE_TIME, USER_ID, FACILITY_ID, UPDATE_ACTION, DC_TRANSACTION_ID, COMPANY_CODE, DC_LICENSE_PLATE_ID, WAREHOUSE,
                     BIN_LOCATION, DC_EQUIPMENT_TARE_WEIGHT, DC_EQUIPMENT_TARE_UNIT, DC_LICENSE_PLATE_STATUS, DC_PARENT_LICENSE_PLATE_ID, 
                     DC_ASN_LOAD_CARRIER_TYPE, WH_XFER_DOC_REFERENCE, DC_LICENSE_PLATE_LINE, PART_CODE, IC_LOT_NUMBER, MH_NUMBER, IC_STATUS_CODE, 
                     QUANTITY_1, COUNT_QUANTITY_1, UOM_1, QUANTITY_2, COUNT_QUANTITY_2, UOM_2, DOC_REFERENCE, DOC_LINE, PHYS_COUNT_NUMBER, 
                     COUNT_SEQ_NUMBER, DC_TARE_WEIGHT_1, DC_TARE_WEIGHT_2, DC_TARE_UNIT, AR_DIVISION, DESPATCH_NOTE, DESPATCH_LINE, AP_DIVISION, 
                     GRN_NUMBER, GRN_LINE_NUMBER, FACTORY, JOB_NUMBER, PROCESS_STAGE, COUNT_SEQ, SOURCE_MODULE, CREDIT_NOTE_NUMBER, CREDIT_NOTE_LINE_NUMBER, 
                     ORIG_BIN_LOCATION, ORIG_SOURCE_MODULE, ORIGINAL_DOCUMENT_NUMBER, ORIGINAL_DOCUMENT_LINE, ORIGINAL_DOCUMENT_SEQUENCE)
                SELECT @HNow, LEFT(@HUser, COL_LENGTH('DC_LICENSE_PLATE_HISTORY', 'USER_ID')), '', 'Add New LPN', '',
                       H.COMPANY_CODE, H.DC_LICENSE_PLATE_ID, H.WAREHOUSE,
                       H.BIN_LOCATION, 0, '', H.DC_LICENSE_PLATE_STATUS, '', '',
                       '', H.DC_LICENSE_PLATE_LINE, H.PART_CODE, H.IC_LOT_NUMBER, 0, H.IC_STATUS_CODE,
                       H.QTY_1, 0, ISNULL(H.UOM_1, ''), H.QTY_2, 0, ISNULL(H.UOM_2, ''), H.DOC_REFERENCE, H.SEQ_NO, 0,
                       0, 0, 0, '', '', '', '', '', '', '', '', '', '',
                       0,
                       @Q_SOURCE_MODULE,
                       0, 0, '',
                       @Q_SOURCE_MODULE, H.ORIGINAL_DOCUMENT_NUMBER, H.ORIGINAL_DOCUMENT_LINE, 0
                FROM #H H
                WHERE NOT EXISTS (SELECT 1 FROM DC_LICENSE_PLATE_HISTORY X
                                  WHERE X.COMPANY_CODE = H.COMPANY_CODE AND X.DC_LICENSE_PLATE_ID = H.DC_LICENSE_PLATE_ID
                                    AND X.DC_LICENSE_PLATE_LINE = H.DC_LICENSE_PLATE_LINE
                                    AND X.UPDATE_ACTION = 'Add New LPN'
                                    AND X.DOC_REFERENCE = H.DOC_REFERENCE AND X.DOC_LINE = H.SEQ_NO);
                SET @HDCLicensePlateHistory = @@ROWCOUNT;

                SET @HStep = 'IC_LOT_TRACE';
                INSERT INTO IC_LOT_TRACE
                    (COMPANY_CODE, IC_LT_FROM_INDICATOR, IC_LT_FROM_DIV_WH_FA, IC_LT_FROM_DOC_PART_JOB, IC_LT_FROM_LINE_LOT_STAGE, 
                    IC_LT_FROM_DOCSEQ_LOTSEQ_LINE, IC_LT_FROM_STATUS, IC_LT_TO_INDICATOR,IC_LT_TO_DIV_WH_FA, IC_LT_TO_DOC_PART_JOB, 
                    IC_LT_TO_LINE_LOT_STAGE, IC_LT_TO_DOCSEQ_LOTSEQ_LINE, IC_LT_TO_STATUS, SOURCE_MODULE, DESCRIPTION, TRANSACTION_TYPE, 
                    MOVEMENT_CODE, SYSTEM_DATE, TRANSACTION_DATE, IC_MOVE_QUANTITY_1, UNIT_OF_MEASURE_1, IC_MOVE_QUANTITY_2, UNIT_OF_MEASURE_2)
                SELECT H.COMPANY_CODE,'', H.WAREHOUSE, H.DOC_REFERENCE, H.SEQ_NO,
                       0, '', 'I', H.WAREHOUSE, H.PART_CODE, H.IC_LOT_NUMBER,
                       0, H.IC_STATUS_CODE, @Q_SOURCE_MODULE, LEFT(ISNULL(IMC.MOVEMENT_DESCRIPTION, ''), COL_LENGTH('IC_LOT_TRACE', 'DESCRIPTION')), '',
                       H.MOVEMENT_CODE, @HNow, @HToday, H.QTY_1, ISNULL(H.UOM_1, ''), H.QTY_2, ISNULL(H.UOM_2, '')
                FROM #H H
                    LEFT JOIN INVENTORY_MOVEMENTS_CONTROL IMC
                        ON IMC.COMPANY_CODE = H.COMPANY_CODE AND IMC.MOVEMENT_CODE = H.MOVEMENT_CODE
                WHERE NOT EXISTS (SELECT 1 FROM IC_LOT_TRACE X
                                  WHERE X.COMPANY_CODE = H.COMPANY_CODE AND X.MOVEMENT_CODE = H.MOVEMENT_CODE
                                    AND X.IC_LT_FROM_DIV_WH_FA = H.WAREHOUSE
                                    AND X.IC_LT_FROM_DOC_PART_JOB = H.DOC_REFERENCE
                                    AND X.IC_LT_FROM_LINE_LOT_STAGE = H.SEQ_NO);
                SET @HLotTrace = @@ROWCOUNT;

                COMMIT TRANSACTION;

                UPDATE T
                SET INV_TRANSACTIONS      = CASE WHEN @HHdrRows  > 0 THEN 'SUCCESS' ELSE 'EXISTS' END,
                    INV_TRANSACTION_LINES = CASE WHEN @HLineRows > 0 THEN 'SUCCESS' ELSE 'EXISTS' END,
                    INV_TRANSACTION_DETAILS = CASE WHEN @HDetails > 0 THEN 'SUCCESS' ELSE 'EXISTS' END,
                    IC_MOVEMENTS = CASE WHEN @HICMovements > 0 THEN 'SUCCESS' ELSE 'EXISTS' END,
                    DC_LICENSE_PLATE_HISTORY = CASE WHEN @HDCLicensePlateHistory > 0 THEN 'SUCCESS' ELSE 'EXISTS' END,
                    IC_LOT_TRACE = CASE WHEN @HLotTrace > 0 THEN 'SUCCESS' ELSE 'EXISTS' END
                FROM #LOAD_TRACK T JOIN #R r ON r.GEM_DBKEY = T.GEM_DBKEY;
            END;
        END TRY
        BEGIN CATCH
            SET @HErrNum  = ERROR_NUMBER();
            SET @HErrLine = ERROR_LINE();
            SET @HErrMsg  = ERROR_MESSAGE();
            IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;     -- only the history transaction is open here; inventory is already committed

            UPDATE T
            SET INV_TRANSACTIONS      = CASE WHEN @HStep = 'INV_TRANSACTIONS' THEN 'FAILED'
                                             WHEN @HHdrRows > 0               THEN 'ROLLED_BACK'
                                             ELSE 'NOT_ATTEMPTED' END,
                INV_TRANSACTION_LINES = CASE WHEN @HStep = 'INV_TRANSACTION_LINES' THEN 'FAILED'
                                             WHEN @HLineRows > 0                 THEN 'ROLLED_BACK'
                                             ELSE 'NOT_ATTEMPTED' END,
                INV_TRANSACTION_DETAILS = CASE WHEN @HStep = 'INV_TRANSACTION_DETAILS' THEN 'FAILED'
                                                WHEN @HDetails > 0               THEN 'ROLLED_BACK'
                                                ELSE 'NOT_ATTEMPTED' END,
                IC_MOVEMENTS = CASE WHEN @HStep = 'IC_MOVEMENTS' THEN 'FAILED'
                                   WHEN @HICMovements > 0          THEN 'ROLLED_BACK'
                                   ELSE 'NOT_ATTEMPTED' END,
                DC_LICENSE_PLATE_HISTORY = CASE WHEN @HStep = 'DC_LICENSE_PLATE_HISTORY' THEN 'FAILED'
                                                WHEN @HDCLicensePlateHistory > 0 THEN 'ROLLED_BACK'
                                                ELSE 'NOT_ATTEMPTED' END,
                IC_LOT_TRACE = CASE WHEN @HStep = 'IC_LOT_TRACE' THEN 'FAILED'
                                   WHEN @HLotTrace > 0          THEN 'ROLLED_BACK'
                                   ELSE 'NOT_ATTEMPTED' END,
                HIST_ERROR_NUMBER     = @HErrNum,
                HIST_ERROR_LINE       = @HErrLine,
                HIST_ERROR_MESSAGE    = @HErrMsg
            FROM #LOAD_TRACK T JOIN #R r ON r.GEM_DBKEY = T.GEM_DBKEY;
        END CATCH;
    END TRY
    BEGIN CATCH
        SET @ErrNum  = ERROR_NUMBER();
        SET @ErrLine = ERROR_LINE();
        SET @ErrMsg  = ERROR_MESSAGE();

        -- undo EVERYTHING done for this one source record (all target tables, counters, temp maps)
        IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;

        IF @Committed = 1
        BEGIN
            -- data was already committed as populated; only the tracker bookkeeping failed
            PRINT 'WARNING: record committed but tracker update failed: ' + @ErrMsg;
            UPDATE #LOAD_TRACK SET FINAL_STATUS = 'P', PROCESSED_AT = SYSDATETIME()
            WHERE GEM_DBKEY IN (SELECT GEM_DBKEY FROM #R);
        END
        ELSE
        BEGIN
            SET @FailStep = @Step;
            SET @FullMsg  = N'[' + ISNULL(@FailStep, N'?') + N'] ' + @ErrMsg
                          + N' (SQL error ' + CONVERT(NVARCHAR(12), @ErrNum) + N', line ' + CONVERT(NVARCHAR(12), @ErrLine) + N')';

            -- tracker (temp-table edits made inside the transaction were rolled back, so write it now)
            UPDATE T
            SET DC_LICENSE_PLATES = CASE WHEN DC_LICENSE_PLATES <> 'PENDING' THEN DC_LICENSE_PLATES
                 WHEN @FailStep = 'DC_LICENSE_PLATES' THEN 'FAILED'
                 WHEN EXISTS (SELECT 1 FROM @Steps S WHERE S.TBL = 'DC_LICENSE_PLATES') THEN 'ROLLED_BACK'
                 ELSE 'NOT_ATTEMPTED' END,
        DC_LICENSE_PLATE_LINES = CASE WHEN DC_LICENSE_PLATE_LINES <> 'PENDING' THEN DC_LICENSE_PLATE_LINES
                 WHEN @FailStep = 'DC_LICENSE_PLATE_LINES' THEN 'FAILED'
                 WHEN EXISTS (SELECT 1 FROM @Steps S WHERE S.TBL = 'DC_LICENSE_PLATE_LINES') THEN 'ROLLED_BACK'
                 ELSE 'NOT_ATTEMPTED' END,
        IC_BIN_DETAIL_STATUS = CASE WHEN IC_BIN_DETAIL_STATUS <> 'PENDING' THEN IC_BIN_DETAIL_STATUS
                 WHEN @FailStep = 'IC_BIN_DETAIL_STATUS' THEN 'FAILED'
                 WHEN EXISTS (SELECT 1 FROM @Steps S WHERE S.TBL = 'IC_BIN_DETAIL_STATUS') THEN 'ROLLED_BACK'
                 ELSE 'NOT_ATTEMPTED' END,
        IC_LOT_STATUS = CASE WHEN IC_LOT_STATUS <> 'PENDING' THEN IC_LOT_STATUS
                 WHEN @FailStep = 'IC_LOT_STATUS' THEN 'FAILED'
                 WHEN EXISTS (SELECT 1 FROM @Steps S WHERE S.TBL = 'IC_LOT_STATUS') THEN 'ROLLED_BACK'
                 ELSE 'NOT_ATTEMPTED' END,
        IC_PRODUCT_STATUS = CASE WHEN IC_PRODUCT_STATUS <> 'PENDING' THEN IC_PRODUCT_STATUS
                 WHEN @FailStep = 'IC_PRODUCT_STATUS' THEN 'FAILED'
                 WHEN EXISTS (SELECT 1 FROM @Steps S WHERE S.TBL = 'IC_PRODUCT_STATUS') THEN 'ROLLED_BACK'
                 ELSE 'NOT_ATTEMPTED' END,
        PART_BATCHES = CASE WHEN PART_BATCHES <> 'PENDING' THEN PART_BATCHES
                 WHEN @FailStep = 'PART_BATCHES' THEN 'FAILED'
                 WHEN EXISTS (SELECT 1 FROM @Steps S WHERE S.TBL = 'PART_BATCHES') THEN 'ROLLED_BACK'
                 ELSE 'NOT_ATTEMPTED' END,
        BIN_LOCATION_DETAILS = CASE WHEN BIN_LOCATION_DETAILS <> 'PENDING' THEN BIN_LOCATION_DETAILS
                 WHEN @FailStep = 'BIN_LOCATION_DETAILS' THEN 'FAILED'
                 WHEN EXISTS (SELECT 1 FROM @Steps S WHERE S.TBL = 'BIN_LOCATION_DETAILS') THEN 'ROLLED_BACK'
                 ELSE 'NOT_ATTEMPTED' END,
        DC_LICENSE_PLATE_LINE_DETAILS = CASE WHEN DC_LICENSE_PLATE_LINE_DETAILS <> 'PENDING' THEN DC_LICENSE_PLATE_LINE_DETAILS
                 WHEN @FailStep = 'DC_LICENSE_PLATE_LINE_DETAILS' THEN 'FAILED'
                 WHEN EXISTS (SELECT 1 FROM @Steps S WHERE S.TBL = 'DC_LICENSE_PLATE_LINE_DETAILS') THEN 'ROLLED_BACK'
                 ELSE 'NOT_ATTEMPTED' END,
        IC_QUALITY_DOCS = CASE WHEN IC_QUALITY_DOCS <> 'PENDING' THEN IC_QUALITY_DOCS
                 WHEN @FailStep = 'IC_QUALITY_DOCS' THEN 'FAILED'
                 WHEN EXISTS (SELECT 1 FROM @Steps S WHERE S.TBL = 'IC_QUALITY_DOCS') THEN 'ROLLED_BACK'
                 ELSE 'NOT_ATTEMPTED' END,
        IC_QUALITY_DOC_LINES = CASE WHEN IC_QUALITY_DOC_LINES <> 'PENDING' THEN IC_QUALITY_DOC_LINES
                 WHEN @FailStep = 'IC_QUALITY_DOC_LINES' THEN 'FAILED'
                 WHEN EXISTS (SELECT 1 FROM @Steps S WHERE S.TBL = 'IC_QUALITY_DOC_LINES') THEN 'ROLLED_BACK'
                 ELSE 'NOT_ATTEMPTED' END,
        IC_QUALITY_DOC_LINE_DETAILS = CASE WHEN IC_QUALITY_DOC_LINE_DETAILS <> 'PENDING' THEN IC_QUALITY_DOC_LINE_DETAILS
                 WHEN @FailStep = 'IC_QUALITY_DOC_LINE_DETAILS' THEN 'FAILED'
                 WHEN EXISTS (SELECT 1 FROM @Steps S WHERE S.TBL = 'IC_QUALITY_DOC_LINE_DETAILS') THEN 'ROLLED_BACK'
                 ELSE 'NOT_ATTEMPTED' END,
                T.FINAL_STATUS = 'F', T.FAIL_TABLE = @FailStep, T.ERROR_NUMBER = @ErrNum,
                T.ERROR_LINE = @ErrLine, T.ERROR_MESSAGE = @FullMsg, T.PROCESSED_AT = SYSDATETIME()
            FROM #LOAD_TRACK T JOIN #R r ON r.GEM_DBKEY = T.GEM_DBKEY;

            UPDATE K
            SET K.STATUS_FLAG = 'F',
                K.RS_MESSAGE_TEXT = LEFT(N'Failed to populate due to: ' + @FullMsg, @MsgMax)
            FROM KAS_DC_LOADS K JOIN #R r ON r.GEM_DBKEY = K.GEM_DBKEY
            WHERE K.STATUS_FLAG = 'V';
        END;
    END CATCH;
END;

-- ---------------------------------------------------------------------------
-- 5. Run summary (the tracker #LOAD_TRACK stays available in this session)
-- ---------------------------------------------------------------------------
SELECT FINAL_STATUS, COUNT(*) AS RECORDS FROM #LOAD_TRACK GROUP BY FINAL_STATUS;

SELECT * FROM #LOAD_TRACK WHERE FINAL_STATUS = 'F' ORDER BY COMPANY_CODE, DC_LICENSE_PLATE_ID, DC_LICENSE_PLATE_LINE;

-- ---------------------------------------------------------------------------
-- 6. History summary (INV_TRANSACTIONS / INV_TRANSACTION_LINES, written per record in the loop above)
-- ---------------------------------------------------------------------------
SELECT INV_TRANSACTIONS, INV_TRANSACTION_LINES, INV_TRANSACTION_DETAILS,IC_MOVEMENTS,DC_LICENSE_PLATE_HISTORY,IC_LOT_TRACE, COUNT(*) AS RECORDS
FROM #LOAD_TRACK
WHERE FINAL_STATUS = 'P'
GROUP BY INV_TRANSACTIONS, INV_TRANSACTION_LINES, INV_TRANSACTION_DETAILS, IC_MOVEMENTS, DC_LICENSE_PLATE_HISTORY, IC_LOT_TRACE
ORDER BY INV_TRANSACTIONS, INV_TRANSACTION_LINES, INV_TRANSACTION_DETAILS, IC_MOVEMENTS, DC_LICENSE_PLATE_HISTORY, IC_LOT_TRACE;

-- loaded records whose history could not be written (the inventory side of these records IS loaded and committed)
SELECT GEM_DBKEY, COMPANY_CODE, DC_LICENSE_PLATE_ID, DC_LICENSE_PLATE_LINE,
       INV_TRANSACTIONS, INV_TRANSACTION_LINES, INV_TRANSACTION_DETAILS, IC_MOVEMENTS, DC_LICENSE_PLATE_HISTORY, HIST_ERROR_NUMBER, HIST_ERROR_LINE, HIST_ERROR_MESSAGE
FROM #LOAD_TRACK
WHERE FINAL_STATUS = 'P'
  AND (INV_TRANSACTIONS IN ('FAILED', 'ROLLED_BACK', 'NOT_ATTEMPTED')
    OR INV_TRANSACTION_LINES IN ('FAILED', 'NOT_ATTEMPTED')
    OR INV_TRANSACTION_DETAILS IN ('FAILED', 'NOT_ATTEMPTED')
    OR IC_MOVEMENTS IN ('FAILED', 'ROLLED_BACK', 'NOT_ATTEMPTED')
    OR DC_LICENSE_PLATE_HISTORY IN ('FAILED', 'ROLLED_BACK', 'NOT_ATTEMPTED')
    OR IC_LOT_TRACE IN ('FAILED', 'ROLLED_BACK', 'NOT_ATTEMPTED')
    OR (INV_TRANSACTIONS = 'NOT_REQUIRED' AND INV_TRANSACTION_LINES = 'NOT_REQUIRED') )  -- last line: committed but history step never ran (e.g. crash)
ORDER BY COMPANY_CODE, DC_LICENSE_PLATE_ID, DC_LICENSE_PLATE_LINE;