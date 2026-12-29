import * as App from '@/../wailsjs/go/main/App';
import { models } from '@/../wailsjs/go/models';
import {
  ApplyPromotionsRequest,
  ApplyPromotionsResult,
  DcInventoryWsBatchResult,
  DcInventoryWsCsvResult,
  DcInventoryWsRow,
  DcInventoryWsRowValidation,
  InventoryAdjustmentDirection,
  InventoryAdjustmentRequest,
  InventoryAdjustmentResult,
  PromotionJob,
  PromotionListItem,
  RossConnectConfig,
} from '@/types/dcloader';

const STORAGE_KEY = 'dc_loader_ross_connect_config';

export const DEFAULT_ROSS_CONNECT_CONFIG: RossConnectConfig = {
  endpointUrl: 'http://localhost/IAF/ConnectWebSite_100/ConnectService.asmx',
  soapAction: 'http://rossinc.com/webservices/ExecuteXML',
  host: '',
  port: '',
  username: '',
  password: '',
  application: '',
  methodNamespace: 'http://www.rossinc.com/DataCollection_Suite.xsd',
  database: 'DEFAULT',
  timeoutSeconds: 600,
};

/** Settings are kept in localStorage, like the SQL connection profiles. */
export function loadRossConnectConfig(): RossConnectConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return { ...DEFAULT_ROSS_CONNECT_CONFIG, ...JSON.parse(raw) };
  } catch (_) {}
  return { ...DEFAULT_ROSS_CONNECT_CONFIG };
}

export function saveRossConnectConfig(cfg: RossConnectConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch (err) {
    console.error('Failed to save Ross Connect settings:', err);
  }
}

/** Minimum needed to make a call. */
export function isRossConnectConfigured(cfg: RossConnectConfig): boolean {
  return Boolean(cfg.endpointUrl.trim() && cfg.host.trim() && cfg.username.trim() && cfg.application.trim());
}

function errorResult(req: ApplyPromotionsRequest, message: string): ApplyPromotionsResult {
  return {
    outcome: 'error',
    errorOccurred: '',
    message,
    simulate: req.simulate,
    request: req,
    promotions: [],
    lines: [],
    messages: [],
    summary: { total: 0, byStatus: {}, linesQualified: 0, linesApplied: 0, linesFailed: 0 },
    durationMs: 0,
    startedAt: new Date().toISOString(),
    rawRequest: '',
    rawResponse: '',
  };
}

function normalise(res: models.ApplyPromotionsResult): ApplyPromotionsResult {
  const r = res as unknown as ApplyPromotionsResult;
  return {
    ...r,
    promotions: r.promotions ?? [],
    lines: r.lines ?? [],
    messages: r.messages ?? [],
    summary: {
      ...r.summary,
      byStatus: r.summary?.byStatus ?? {},
    },
  };
}

function normaliseJob(j: models.PromotionJob | null): PromotionJob | null {
  if (!j) return null;
  const job = j as unknown as PromotionJob;
  return {
    ...job,
    result: job.result ? normalise(job.result as any) : null,
    callResult: job.callResult ? normalise(job.callResult as any) : null,
  };
}

export const JOB_FINAL_STATUSES = ['DONE', 'FAILED', 'CANCELLED', 'ABANDONED'];
/** seconds without progress before a RUNNING job is shown as stalled */
export const JOB_STALE_SECONDS = 30 * 60;

export const rossConnectClient = {
  /** Starts Apply Promotions as a background job; returns the job id. */
  async startPromotionJob(cfg: RossConnectConfig, req: ApplyPromotionsRequest): Promise<string> {
    return App.StartPromotionJob(
      models.RossConnectConfig.createFrom(cfg),
      models.ApplyPromotionsRequest.createFrom(req)
    );
  },

  async getPromotionJob(jobId: string, msgAfter: number, includeLines: boolean): Promise<PromotionJob | null> {
    return normaliseJob(await App.GetPromotionJob(jobId, msgAfter, includeLines));
  },

  async getLatestPromotionJob(companyCode: string): Promise<PromotionJob | null> {
    return normaliseJob(await App.GetLatestPromotionJob(companyCode));
  },

  cancelPromotionJob(jobId: string): Promise<void> {
    return App.CancelPromotionJob(jobId);
  },

  abandonPromotionJob(jobId: string): Promise<void> {
    return App.AbandonPromotionJob(jobId);
  },

  async applyPromotions(cfg: RossConnectConfig, req: ApplyPromotionsRequest): Promise<ApplyPromotionsResult> {
    try {
      const res = await App.ApplyPromotions(
        models.RossConnectConfig.createFrom(cfg),
        models.ApplyPromotionsRequest.createFrom(req)
      );
      return normalise(res);
    } catch (err: any) {
      return errorResult(req, err?.message || String(err));
    }
  },

  async testConnection(cfg: RossConnectConfig, companyCode: string): Promise<ApplyPromotionsResult> {
    const req: ApplyPromotionsRequest = {
      companyCode,
      programFrom: '',
      programTo: '',
      promotionFrom: '~TEST~',
      promotionTo: '~TEST~',
      simulate: true,
    };
    try {
      const res = await App.TestRossConnect(models.RossConnectConfig.createFrom(cfg), companyCode);
      return normalise(res);
    } catch (err: any) {
      return errorResult(req, err?.message || String(err));
    }
  },

  /**
   * Ross Deactivate option through RS_APPLY_PROMOTIONS (TP_ACTION=DEACTIVATE).
   * codes = 'ALL' deactivates every promotion of the company (blank ranges);
   * otherwise one call per code, results merged. simulate = checks only.
   */
  async deactivatePromotions(
    cfg: RossConnectConfig,
    companyCode: string,
    codes: string[] | 'ALL',
    simulate: boolean
  ): Promise<ApplyPromotionsResult> {
    const call = async (code: string): Promise<ApplyPromotionsResult> => {
      const req: ApplyPromotionsRequest = {
        companyCode,
        programFrom: '',
        programTo: '',
        promotionFrom: code,
        promotionTo: code,
        simulate,
        action: 'DEACTIVATE',
      };
      try {
        const res = await App.DeactivatePromotions(
          models.RossConnectConfig.createFrom(cfg),
          models.ApplyPromotionsRequest.createFrom(req)
        );
        return normalise(res);
      } catch (err: any) {
        return errorResult(req, err?.message || String(err));
      }
    };

    if (codes === 'ALL') return call('');

    const results: ApplyPromotionsResult[] = [];
    for (const code of codes) results.push(await call(code));
    if (results.length === 1) return results[0];
    return mergeDeactivationResults(results);
  },

  async listPromotions(companyCode: string, search: string): Promise<PromotionListItem[]> {
    const res = await App.ListPromotions(companyCode, search);
    return (res ?? []) as PromotionListItem[];
  },

  async executeInventoryAdjustmentV2(
    cfg: RossConnectConfig,
    req: InventoryAdjustmentRequest
  ): Promise<InventoryAdjustmentResult> {
    try {
      const res = await App.ExecuteInventoryAdjustmentV2(
        models.RossConnectConfig.createFrom(cfg),
        models.InventoryAdjustmentRequest.createFrom(req)
      );
      const r = res as unknown as InventoryAdjustmentResult;
      return {
        ...r,
        lines: r.lines ?? [],
        chars: r.chars ?? [],
        messages: r.messages ?? [],
      };
    } catch (err: any) {
      return {
        outcome: 'error',
        errorOccurred: '',
        message: err?.message || String(err),
        direction: req.direction,
        service: req.direction === 'DECREASE' ? 'RS_DECR_INVENTORY_V2' : 'RS_INCR_INVENTORY_V2',
        request: req,
        control: null,
        lines: [],
        chars: [],
        messages: [],
        durationMs: 0,
        startedAt: new Date().toISOString(),
        rawRequest: '',
        rawResponse: '',
      };
    }
  },

  async selectAndParseDcInventoryWsCsv(): Promise<DcInventoryWsCsvResult> {
    const res = await App.SelectAndParseDcInventoryWsCsv();
    return {
      canceled: res.canceled,
      fileName: res.fileName,
      rows: (res.rows ?? []) as unknown as DcInventoryWsRow[],
    };
  },

  async validateDcInventoryWsBatch(
    direction: InventoryAdjustmentDirection,
    defaultCompanyCode: string,
    rows: DcInventoryWsRow[]
  ): Promise<DcInventoryWsRowValidation[]> {
    const res = await App.ValidateDcInventoryWsBatch(
      direction,
      defaultCompanyCode,
      rows.map((r) => models.DcInventoryWsRow.createFrom(r))
    );
    return (res ?? []).map((v) => ({
      rowIndex: v.rowIndex,
      valid: v.valid,
      errors: v.errors ?? [],
      warnings: v.warnings ?? [],
    }));
  },

  async executeDcInventoryWsBatch(
    cfg: RossConnectConfig,
    direction: InventoryAdjustmentDirection,
    rows: DcInventoryWsRow[]
  ): Promise<DcInventoryWsBatchResult> {
    const res = await App.ExecuteDcInventoryWsBatch(
      models.RossConnectConfig.createFrom(cfg),
      direction,
      rows.map((r) => models.DcInventoryWsRow.createFrom(r))
    );
    const r = res as unknown as DcInventoryWsBatchResult;
    return {
      ...r,
      rows: (r.rows ?? []).map((row) => ({
        ...row,
        messages: row.messages ?? [],
      })),
    };
  },

  cancelDcInventoryWsBatch(): Promise<void> {
    return App.CancelDcInventoryWsBatch();
  },
};

export function dcInventoryWsTemplateCsv(): string {
  return [
    [
      'COMPANY_CODE',
      'DIVISION',
      'WAREHOUSE',
      'MOVEMENT_CODE',
      'PART_CODE',
      'IC_LOT_NUMBER',
      'DC_LICENSE_PLATE_ID',
      'BIN_LOCATION',
      'MANUFACTURING_DATE',
      'UOM_1',
      'QUANTITY_1',
      'UOM_2',
      'QUANTITY_2',
    ].join(','),
    ['', '', '12', '', 'P100878', '', '', '08FULL', '22-DEC-2026', 'EA', '10', '', ''].join(','),
  ].join('\n');
}

export function dcInventoryWsResultsToCsv(result: DcInventoryWsBatchResult): string {
  const esc = (v: unknown) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = [
    'Row',
    'Status',
    'Warehouse',
    'Movement',
    'Part Code',
    'Input Lot',
    'Result Lot',
    'Input LPN',
    'Result LPN',
    'Bin',
    'Mfg Date',
    'UOM 1',
    'Qty 1',
    'Message',
  ];
  const lines = result.rows.map((r) =>
    [
      r.rowIndex + 1,
      r.outcome.toUpperCase(),
      r.input.warehouse,
      r.input.movementCode,
      r.input.partCode,
      r.input.icLotNumber,
      r.returnedRow?.icLotNumber ?? '',
      r.input.dcLicensePlateId,
      r.returnedRow?.dcLicensePlateId ?? '',
      r.returnedRow?.binLocation || r.input.binLocation,
      r.input.manufacturingDate,
      r.input.uom1,
      r.input.quantity1,
      r.message,
    ]
      .map(esc)
      .join(',')
  );
  return [header.join(','), ...lines].join('\n');
}

/** CSV export of the per-promotion results. */
export function promotionResultsToCsv(result: ApplyPromotionsResult): string {
  const esc = (v: unknown) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = [
    'Program',
    'Promotion',
    'Description',
    'Was Active',
    'Status',
    'Qualified',
    'Applied',
    'Failed',
    'Reason',
  ];
  const lines = result.promotions.map((p) =>
    [
      p.programId,
      p.promotionCode,
      p.description,
      p.promotionStatus,
      p.applyStatus,
      p.linesQualified,
      p.linesApplied,
      p.linesFailed,
      p.applyStatusDesc,
    ]
      .map(esc)
      .join(',')
  );
  return [header.join(','), ...lines].join('\n');
}

/** CSV export of the qualified order lines (preview grid). */
export function promotionLinesToCsv(result: ApplyPromotionsResult): string {
  const esc = (v: unknown) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = [
    'Promotion', 'Division', 'Order', 'Line', 'Customer', 'Warehouse', 'Product', 'Price Type', 'Price Date',
    'Order Qty', 'Unit', 'Price Qty', 'Price Unit', 'Sales Price', 'Line Value', 'Current Discount',
    'New Discount', 'Discount %', 'Line Tax',
  ];
  const lines = result.lines.map((l) =>
    [
      l.promotionCode, l.division, l.orderNumber, l.orderLineNumber, l.customerNumber, l.warehouse, l.partCode,
      l.priceType, l.priceDate, l.orderQuantity, l.unitSales, l.priceQuantity, l.unitPrice, l.salesPrice,
      l.lineValue, l.currentDiscount, l.newDiscount, l.lineDiscountPercent, l.lineTax,
    ]
      .map(esc)
      .join(',')
  );
  return [header.join(','), ...lines].join('\n');
}

/** Display labels for the deactivation statuses (TP_APPLY_STATUS, max 10 chars). */
export const DEACTIVATION_STATUS_LABELS: Record<string, string> = {
  DISABLED: 'Deactivated',
  SIMULATED: 'Can be deactivated',
  IN_USE: 'In use - not deactivated',
  INACTIVE: 'Already inactive',
  SKIPPED: 'Not found',
  FAILED: 'Failed',
};

const OUTCOME_RANK: Record<string, number> = { info: 0, warn: 1, fatal: 2, error: 3 };

/** Merge the per-code deactivation calls into one result. */
function mergeDeactivationResults(results: ApplyPromotionsResult[]): ApplyPromotionsResult {
  const first = results[0];
  const merged: ApplyPromotionsResult = {
    ...first,
    promotions: results.flatMap((r) => r.promotions),
    lines: [],
    messages: results.flatMap((r) => r.messages),
    durationMs: results.reduce((a, r) => a + (r.durationMs || 0), 0),
    rawRequest: results.map((r) => r.rawRequest).join('\n\n'),
    rawResponse: results.map((r) => r.rawResponse).join('\n\n'),
    outcome: results.reduce(
      (worst, r) => ((OUTCOME_RANK[r.outcome] ?? 3) > (OUTCOME_RANK[worst] ?? 3) ? r.outcome : worst),
      'info' as ApplyPromotionsResult['outcome']
    ),
    summary: { total: 0, byStatus: {}, linesQualified: 0, linesApplied: 0, linesFailed: 0 },
  };
  for (const p of merged.promotions) {
    merged.summary.total++;
    merged.summary.byStatus[p.applyStatus] = (merged.summary.byStatus[p.applyStatus] ?? 0) + 1;
  }
  // a call that failed outright has no promotion row: keep its message
  const failures = results.filter((r) => r.outcome === 'error' || r.outcome === 'fatal').map((r) => r.message);
  const parts = Object.entries(merged.summary.byStatus).map(
    ([st, n]) => `${n} ${(DEACTIVATION_STATUS_LABELS[st] ?? st).toLowerCase()}`
  );
  const mode = first.simulate ? 'Deactivation check' : 'Deactivation';
  merged.message =
    `${mode} ${merged.outcome === 'info' ? 'completed' : 'completed with warnings'}: ` +
    `${merged.summary.total} promotion(s)${parts.length ? ': ' + parts.join(', ') : ''}.` +
    (failures.length ? ' ' + failures.join(' ') : '');
  return merged;
}
