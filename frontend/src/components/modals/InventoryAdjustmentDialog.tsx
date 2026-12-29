import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpDown,
  Plus,
  Trash2,
  Play,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Upload,
  Download,
  ShieldCheck,
  Square,
  RotateCcw,
  Settings,
} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '../ui/dialog';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { DatePicker } from '../ui/date-picker';
import {
  DcInventoryWsBatchResult,
  DcInventoryWsRow,
  DcInventoryWsRowResult,
  DcInventoryWsRowValidation,
  InventoryAdjustmentDirection,
  RossConnectConfig,
} from '../../types/dcloader';
import {
  dcInventoryWsResultsToCsv,
  dcInventoryWsTemplateCsv,
  isRossConnectConfigured,
  rossConnectClient,
} from '../../lib/rossConnectClient';
import { EventsOff, EventsOn } from '../../../wailsjs/runtime/runtime';

interface InventoryAdjustmentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  config: RossConnectConfig;
  companyCode: string;
  onOpenSettings: () => void;
  onComplete?: (result: DcInventoryWsBatchResult) => void;
}

function emptyRow(): DcInventoryWsRow {
  return {
    companyCode: '',
    division: '',
    warehouse: '',
    movementCode: '',
    partCode: '',
    icLotNumber: '',
    dcLicensePlateId: '',
    binLocation: '',
    manufacturingDate: '',
    uom1: '',
    quantity1: '',
    uom2: '',
    quantity2: '',
  };
}

function downloadCsv(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export const InventoryAdjustmentDialog: React.FC<InventoryAdjustmentDialogProps> = ({
  open,
  onOpenChange,
  config,
  companyCode,
  onOpenSettings,
  onComplete,
}) => {
  const [direction, setDirection] = useState<InventoryAdjustmentDirection>('INCREASE');
  const [rows, setRows] = useState<DcInventoryWsRow[]>([emptyRow()]);
  const [fileName, setFileName] = useState<string>('');
  const [importError, setImportError] = useState<string>('');

  const [validations, setValidations] = useState<Record<number, DcInventoryWsRowValidation>>({});
  const [validating, setValidating] = useState(false);

  const [running, setRunning] = useState(false);
  const [confirmApply, setConfirmApply] = useState(false);
  const [progress, setProgress] = useState<{ completed: number; total: number }>({ completed: 0, total: 0 });
  const [rowResults, setRowResults] = useState<Record<number, DcInventoryWsRowResult>>({});
  const [batchResult, setBatchResult] = useState<DcInventoryWsBatchResult | null>(null);
  const [selectedRowIdx, setSelectedRowIdx] = useState<number | null>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (payload: any) => {
      if (!payload) return;
      setProgress({ completed: payload.completed ?? 0, total: payload.total ?? 0 });
      if (payload.result) {
        const r = payload.result as DcInventoryWsRowResult;
        setRowResults((prev) => ({ ...prev, [r.rowIndex]: r }));
      }
    };
    EventsOn('dc_inv_ws:progress', handler);
    return () => {
      EventsOff('dc_inv_ws:progress');
    };
  }, [open]);

  const resetResults = () => {
    setValidations({});
    setRowResults({});
    setBatchResult(null);
    setConfirmApply(false);
    setSelectedRowIdx(null);
  };

  const handleDirectionChange = (next: InventoryAdjustmentDirection) => {
    if (running) return;
    setDirection(next);
    resetResults();
  };

  const updateRow = (index: number, patch: Partial<DcInventoryWsRow>) => {
    setRows((prev) => prev.map((r, i) => (i === index ? { ...r, ...patch } : r)));
    setValidations((prev) => {
      if (!prev[index]) return prev;
      const next = { ...prev };
      delete next[index];
      return next;
    });
  };

  const addRow = () => {
    setRows((prev) => [...prev, emptyRow()]);
    resetResults();
  };

  const removeRow = (index: number) => {
    setRows((prev) => (prev.length <= 1 ? [emptyRow()] : prev.filter((_, i) => i !== index)));
    resetResults();
  };

  const handleImportCsv = async () => {
    setImportError('');
    try {
      const res = await rossConnectClient.selectAndParseDcInventoryWsCsv();
      if (res.canceled) return;
      setRows(res.rows);
      setFileName(res.fileName);
      resetResults();
    } catch (err: any) {
      setImportError(err?.message || String(err));
    }
  };

  const handleValidate = async () => {
    setValidating(true);
    setImportError('');
    setConfirmApply(false);
    setBatchResult(null);
    setRowResults({});
    try {
      const res = await rossConnectClient.validateDcInventoryWsBatch(direction, companyCode, rows);
      const map: Record<number, DcInventoryWsRowValidation> = {};
      res.forEach((v) => {
        map[v.rowIndex] = v;
      });
      setValidations(map);
    } catch (err: any) {
      setImportError(err?.message || String(err));
    } finally {
      setValidating(false);
    }
  };

  const validationStats = useMemo(() => {
    const entries = Object.values(validations);
    const validatedCount = entries.length;
    const validCount = entries.filter((v) => v.valid).length;
    const invalidCount = entries.filter((v) => !v.valid).length;
    return { validatedCount, validCount, invalidCount, allValidated: validatedCount === rows.length && rows.length > 0 };
  }, [validations, rows.length]);

  const validRowsForApply = useMemo(() => {
    return rows.filter((_, i) => validations[i]?.valid);
  }, [rows, validations]);

  const handleApply = async () => {
    setConfirmApply(false);
    setRunning(true);
    setRowResults({});
    setBatchResult(null);
    setProgress({ completed: 0, total: validRowsForApply.length });
    try {
      const res = await rossConnectClient.executeDcInventoryWsBatch(config, direction, validRowsForApply);
      setBatchResult(res);
      const mapped: Record<number, DcInventoryWsRowResult> = {};
      res.rows.forEach((r) => {
        mapped[r.rowIndex] = r;
      });
      setRowResults(mapped);
      onComplete?.(res);
    } finally {
      setRunning(false);
    }
  };

  const handleRetryFailed = () => {
    if (!batchResult) return;
    const failedInputs = batchResult.rows
      .filter((r) => r.outcome !== 'info')
      .map((r) => r.input);
    if (failedInputs.length === 0) return;
    setRows(failedInputs);
    setFileName('Retry failed rows');
    resetResults();
  };

  const configured = isRossConnectConfigured(config);
  const selectedResult = selectedRowIdx !== null ? rowResults[selectedRowIdx] : null;

  return (
    <Dialog open={open} onOpenChange={(o) => !running && onOpenChange(o)}>
      <DialogContent className="sm:max-w-[1150px] max-h-[92vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center justify-between gap-2 text-base pr-6">
            <span className="flex items-center gap-2">
              <ArrowUpDown className="w-4 h-4 text-sky-500" />
              Inventory Adjustment
            </span>
            <Button
              size="sm"
              variant="ghost"
              onClick={onOpenSettings}
              disabled={running}
              className="text-xs h-7 px-2"
            >
              <Settings className="w-3.5 h-3.5 mr-1" />
              Connection Settings
            </Button>
          </DialogTitle>
          <DialogDescription className="text-xs">
            Import a CSV batch or enter rows manually, validate against Ross data, and apply inventory increases or decreases.
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto space-y-3 pr-1 text-xs">
          {!configured && (
            <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-300 flex items-center justify-between gap-2">
              <span>Web service connection settings are not configured yet.</span>
              <Button size="sm" variant="outline" onClick={onOpenSettings} className="text-xs shrink-0 h-7">
                Configure
              </Button>
            </div>
          )}

          {/* Top Controls: Direction + Batch Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg bg-secondary/40 border border-border">
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant={direction === 'INCREASE' ? 'default' : 'outline'}
                onClick={() => handleDirectionChange('INCREASE')}
                disabled={running}
                className="text-xs h-7"
              >
                Increase Inventory
              </Button>
              <Button
                type="button"
                size="sm"
                variant={direction === 'DECREASE' ? 'default' : 'outline'}
                onClick={() => handleDirectionChange('DECREASE')}
                disabled={running}
                className="text-xs h-7"
              >
                Decrease Inventory
              </Button>
              {fileName && (
                <span className="ml-2 text-[11px] text-muted-foreground font-mono truncate max-w-[220px]">
                  {fileName} ({rows.length} row{rows.length === 1 ? '' : 's'})
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <Button type="button" size="sm" variant="outline" onClick={handleImportCsv} disabled={running} className="h-7 text-xs">
                <Upload className="w-3.5 h-3.5 mr-1" />
                Import CSV
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => downloadCsv('inventory_adjustment_template.csv', dcInventoryWsTemplateCsv())}
                disabled={running}
                className="h-7 text-xs"
              >
                <Download className="w-3.5 h-3.5 mr-1" />
                Template
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={addRow} disabled={running} className="h-7 text-xs">
                <Plus className="w-3.5 h-3.5 mr-1" />
                Add Row
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setRows([emptyRow()]);
                  setFileName('');
                  setImportError('');
                  resetResults();
                }}
                disabled={running}
                className="h-7 text-xs text-muted-foreground"
              >
                Clear
              </Button>
            </div>
          </div>

          {importError && (
            <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs">
              {importError}
            </div>
          )}

          {/* Batch Grid */}
          <div className="border border-border rounded-lg overflow-hidden">
            <div className="overflow-x-auto max-h-[380px]">
              <table className="w-full text-xs border-collapse">
                <thead className="sticky top-0 bg-secondary/95 backdrop-blur z-10 border-b border-border">
                  <tr className="text-left text-[11px] text-muted-foreground">
                    <th className="py-2 px-2">#</th>
                    <th className="py-2 px-1.5">Company</th>
                    <th className="py-2 px-1.5">Division</th>
                    <th className="py-2 px-1.5">Warehouse *</th>
                    <th className="py-2 px-1.5">Movement *</th>
                    <th className="py-2 px-1.5">Part Code *</th>
                    <th className="py-2 px-1.5">Lot Number</th>
                    <th className="py-2 px-1.5">LPN</th>
                    <th className="py-2 px-1.5">Bin</th>
                    <th className="py-2 px-1.5">Mfg Date</th>
                    <th className="py-2 px-1.5">UOM 1 *</th>
                    <th className="py-2 px-1.5">Qty 1 *</th>
                    <th className="py-2 px-1.5">UOM 2</th>
                    <th className="py-2 px-1.5">Qty 2</th>
                    <th className="py-2 px-2">Status / Result</th>
                    <th className="py-2 px-1.5 w-7"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/50">
                  {rows.map((row, idx) => {
                    const val = validations[idx];
                    const res = rowResults[idx];
                    const isSelected = selectedRowIdx === idx;
                    return (
                      <tr
                        key={idx}
                        className={`${
                          val && !val.valid
                            ? 'bg-rose-500/5'
                            : res?.outcome === 'info'
                              ? 'bg-emerald-500/5'
                              : res && res.outcome !== 'info'
                                ? 'bg-rose-500/5'
                                : ''
                        }`}
                      >
                        <td className="py-1 px-2 font-mono text-muted-foreground">{idx + 1}</td>
                        <td className="py-1 px-1">
                          <Input
                            value={row.companyCode}
                            onChange={(e) => updateRow(idx, { companyCode: e.target.value })}
                            disabled={running}
                            className="h-7 text-xs font-mono w-14"
                          />
                        </td>
                        <td className="py-1 px-1">
                          <Input
                            value={row.division}
                            onChange={(e) => updateRow(idx, { division: e.target.value })}
                            disabled={running}
                            className="h-7 text-xs font-mono w-14"
                          />
                        </td>
                        <td className="py-1 px-1">
                          <Input
                            value={row.warehouse}
                            onChange={(e) => updateRow(idx, { warehouse: e.target.value })}
                            disabled={running}
                            className="h-7 text-xs font-mono w-16"
                          />
                        </td>
                        <td className="py-1 px-1">
                          <Input
                            value={row.movementCode}
                            onChange={(e) => updateRow(idx, { movementCode: e.target.value.toUpperCase() })}
                            disabled={running}
                            className="h-7 text-xs font-mono w-20"
                          />
                        </td>
                        <td className="py-1 px-1">
                          <Input
                            value={row.partCode}
                            onChange={(e) => updateRow(idx, { partCode: e.target.value })}
                            disabled={running}
                            className="h-7 text-xs font-mono w-28"
                          />
                        </td>
                        <td className="py-1 px-1">
                          <Input
                            value={row.icLotNumber}
                            onChange={(e) => updateRow(idx, { icLotNumber: e.target.value.toUpperCase() })}
                            disabled={running}
                            className="h-7 text-xs font-mono w-24"
                          />
                        </td>
                        <td className="py-1 px-1">
                          <Input
                            value={row.dcLicensePlateId}
                            onChange={(e) => updateRow(idx, { dcLicensePlateId: e.target.value.toUpperCase() })}
                            disabled={running}
                            className="h-7 text-xs font-mono w-32"
                          />
                        </td>
                        <td className="py-1 px-1">
                          <Input
                            value={row.binLocation}
                            onChange={(e) => updateRow(idx, { binLocation: e.target.value })}
                            disabled={running}
                            className="h-7 text-xs font-mono w-20"
                          />
                        </td>
                        <td className="py-1 px-1">
                          <DatePicker
                            value={row.manufacturingDate}
                            onChange={(manufacturingDate) => updateRow(idx, { manufacturingDate })}
                            disabled={running}
                            className="w-32"
                          />
                        </td>
                        <td className="py-1 px-1">
                          <Input
                            value={row.uom1}
                            onChange={(e) => updateRow(idx, { uom1: e.target.value.toUpperCase() })}
                            disabled={running}
                            className="h-7 text-xs font-mono w-14"
                          />
                        </td>
                        <td className="py-1 px-1">
                          <Input
                            value={row.quantity1}
                            onChange={(e) => updateRow(idx, { quantity1: e.target.value })}
                            disabled={running}
                            className="h-7 text-xs font-mono w-16"
                          />
                        </td>
                        <td className="py-1 px-1">
                          <Input
                            value={row.uom2}
                            onChange={(e) => updateRow(idx, { uom2: e.target.value.toUpperCase() })}
                            disabled={running}
                            className="h-7 text-xs font-mono w-14"
                          />
                        </td>
                        <td className="py-1 px-1">
                          <Input
                            value={row.quantity2}
                            onChange={(e) => updateRow(idx, { quantity2: e.target.value })}
                            disabled={running}
                            className="h-7 text-xs font-mono w-16"
                          />
                        </td>
                        <td className="py-1 px-2 min-w-[200px]">
                          {res ? (
                            <button
                              type="button"
                              onClick={() => setSelectedRowIdx(isSelected ? null : idx)}
                              className="text-left flex items-start gap-1.5 hover:underline cursor-pointer"
                            >
                              {res.outcome === 'info' ? (
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0 mt-0.5" />
                              ) : (
                                <XCircle className="w-3.5 h-3.5 text-rose-500 shrink-0 mt-0.5" />
                              )}
                              <span className="text-[11px] leading-tight">
                                {res.message}
                              </span>
                            </button>
                          ) : val ? (
                            val.valid ? (
                              <div className="flex items-start gap-1 text-emerald-600 dark:text-emerald-400 text-[11px]">
                                <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                                <span>{val.warnings.length > 0 ? val.warnings[0] : 'Valid'}</span>
                              </div>
                            ) : (
                              <div className="flex items-start gap-1 text-rose-600 dark:text-rose-400 text-[11px]">
                                <XCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                                <span>{val.errors.join(' ')}</span>
                              </div>
                            )
                          ) : (
                            <span className="text-[11px] text-muted-foreground">Pending validation</span>
                          )}
                        </td>
                        <td className="py-1 px-1">
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => removeRow(idx)}
                            disabled={running}
                            className="h-7 w-7 p-0 text-muted-foreground hover:text-rose-500"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Validation Summary */}
          {validationStats.validatedCount > 0 && !running && !batchResult && (
            <div className="p-2.5 rounded-lg bg-secondary/40 border border-border flex items-center justify-between text-xs">
              <div className="flex items-center gap-4">
                <span>Total: <strong>{rows.length}</strong></span>
                <span className="text-emerald-600 dark:text-emerald-400">Valid: <strong>{validationStats.validCount}</strong></span>
                {validationStats.invalidCount > 0 && (
                  <span className="text-rose-600 dark:text-rose-400">Invalid: <strong>{validationStats.invalidCount}</strong></span>
                )}
              </div>
              {validationStats.invalidCount > 0 && (
                <span className="text-[11px] text-muted-foreground">
                  Fix invalid rows and re-validate, or apply only the valid rows.
                </span>
              )}
            </div>
          )}

          {/* Live Confirmation */}
          {confirmApply && (
            <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/30 flex items-center justify-between gap-3">
              <div className="flex items-start gap-2 text-amber-800 dark:text-amber-300">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold">Confirm {direction === 'INCREASE' ? 'Inventory Increase' : 'Inventory Decrease'}</p>
                  <p className="text-[11px]">
                    This will apply <strong>{validRowsForApply.length}</strong> validated row(s) directly to Ross inventory.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <Button size="sm" variant="ghost" onClick={() => setConfirmApply(false)} className="text-xs h-7">
                  Cancel
                </Button>
                <Button size="sm" onClick={handleApply} className="text-xs h-7">
                  Confirm Apply
                </Button>
              </div>
            </div>
          )}

          {/* Progress Bar */}
          {running && (
            <div className="p-3 rounded-lg bg-sky-500/10 border border-sky-500/30 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sky-700 dark:text-sky-300">
                <RefreshCw className="w-4 h-4 animate-spin" />
                <span>
                  Processing row {progress.completed} of {progress.total}...
                </span>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => rossConnectClient.cancelDcInventoryWsBatch()}
                className="h-7 text-xs"
              >
                <Square className="w-3 h-3 mr-1" />
                Cancel
              </Button>
            </div>
          )}

          {/* Batch Result Banner */}
          {batchResult && (
            <div className="p-3 rounded-lg border border-border bg-secondary/30 flex items-center justify-between gap-3">
              <div className="flex items-center gap-4 text-xs">
                <span className="font-semibold">
                  {batchResult.cancelled ? 'Batch Cancelled' : 'Batch Completed'}
                </span>
                <span className="text-emerald-600 dark:text-emerald-400">Succeeded: <strong>{batchResult.succeeded}</strong></span>
                <span className="text-rose-600 dark:text-rose-400">Failed: <strong>{batchResult.failed}</strong></span>
                {batchResult.skipped > 0 && (
                  <span className="text-muted-foreground">Skipped: <strong>{batchResult.skipped}</strong></span>
                )}
                <span className="font-mono text-muted-foreground">{(batchResult.durationMs / 1000).toFixed(2)}s</span>
              </div>
              <div className="flex items-center gap-1.5">
                {batchResult.failed > 0 && (
                  <Button type="button" size="sm" variant="outline" onClick={handleRetryFailed} className="h-7 text-xs">
                    <RotateCcw className="w-3.5 h-3.5 mr-1" />
                    Retry Failed ({batchResult.failed})
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => downloadCsv('inventory_adjustment_results.csv', dcInventoryWsResultsToCsv(batchResult))}
                  className="h-7 text-xs"
                >
                  <Download className="w-3.5 h-3.5 mr-1" />
                  Export Results
                </Button>
              </div>
            </div>
          )}

          {/* Selected Row Messages */}
          {selectedResult && (
            <div className="border border-border rounded-lg overflow-hidden">
              <div className="px-3 py-2 bg-secondary/40 flex items-center justify-between text-xs font-medium">
                <span>Row #{selectedResult.rowIndex + 1} Processing Messages ({selectedResult.messages.length})</span>
                <button type="button" onClick={() => setSelectedRowIdx(null)} className="text-[11px] text-muted-foreground hover:text-foreground">
                  Hide
                </button>
              </div>
              <div className="max-h-40 overflow-y-auto divide-y divide-border/50">
                {selectedResult.messages.map((m, i) => (
                  <div key={i} className="px-3 py-1.5 flex items-start gap-3 text-[11px]">
                    <span className="font-mono text-muted-foreground w-16 shrink-0">{m.number || '-'}</span>
                    <span className="text-foreground">{m.text}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <DialogFooter className="pt-2 border-t border-border flex items-center justify-between">
          <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)} disabled={running}>
            Close
          </Button>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={handleValidate}
              disabled={running || validating || rows.length === 0}
            >
              {validating ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                  Validating...
                </>
              ) : (
                <>
                  <ShieldCheck className="w-3.5 h-3.5 mr-1.5" />
                  Validate Rows
                </>
              )}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => setConfirmApply(true)}
              disabled={!configured || running || validating || !validationStats.allValidated || validRowsForApply.length === 0 || confirmApply}
            >
              <Play className="w-3.5 h-3.5 mr-1.5" />
              Apply Valid Rows ({validRowsForApply.length})
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
