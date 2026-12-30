import React, { useEffect, useMemo, useRef, useState } from 'react';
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
  FileText,
  Copy,
  Check,
  Terminal,
  Info,
} from 'lucide-react';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Badge } from '../ui/badge';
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

interface InventoryAdjustmentViewProps {
  config: RossConnectConfig;
  companyCode: string;
  onOpenSettings: () => void;
  onComplete?: (result: DcInventoryWsBatchResult) => void;
}

interface ActivityLogItem {
  id: string;
  time: string;
  level: 'info' | 'success' | 'warn' | 'error';
  text: string;
}

type DetailTab = 'activity' | 'messages' | 'payload';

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

function formatTime(): string {
  return new Date().toLocaleTimeString([], { hour12: false });
}

export const InventoryAdjustmentView: React.FC<InventoryAdjustmentViewProps> = ({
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
  const [detailTab, setDetailTab] = useState<DetailTab>('activity');
  const [logs, setLogs] = useState<ActivityLogItem[]>([]);
  const [copiedField, setCopiedField] = useState<'req' | 'res' | null>(null);
  const logEndRef = useRef<HTMLDivElement>(null);

  const addLog = (level: ActivityLogItem['level'], text: string) => {
    setLogs((prev) => [
      ...prev,
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        time: formatTime(),
        level,
        text,
      },
    ]);
  };

  useEffect(() => {
    const handler = (payload: any) => {
      if (!payload) return;
      setProgress({ completed: payload.completed ?? 0, total: payload.total ?? 0 });
      if (payload.result) {
        const r = payload.result as DcInventoryWsRowResult;
        setRowResults((prev) => ({ ...prev, [r.rowIndex]: r }));
        const level: ActivityLogItem['level'] =
          r.outcome === 'info' ? 'success' : r.outcome === 'skipped' ? 'warn' : 'error';
        const lpnInfo = r.returnedRow?.dcLicensePlateId ? ` | LPN: ${r.returnedRow.dcLicensePlateId}` : '';
        const lotInfo = r.returnedRow?.icLotNumber ? ` | Lot: ${r.returnedRow.icLotNumber}` : '';
        addLog(
          level,
          `Row ${r.rowIndex + 1} (${r.input.partCode || '-'}, qty ${r.input.quantity1 || '-'}) → ${r.outcome.toUpperCase()}: ${r.message}${lpnInfo}${lotInfo} (${(r.durationMs / 1000).toFixed(2)}s)`
        );
      }
    };
    EventsOn('dc_inv_ws:progress', handler);
    return () => {
      EventsOff('dc_inv_ws:progress');
    };
  }, []);

  useEffect(() => {
    if (detailTab === 'activity') {
      logEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [logs, detailTab]);

  const resetResults = () => {
    setValidations({});
    setRowResults({});
    setBatchResult(null);
    setConfirmApply(false);
    setSelectedRowIdx(null);
  };

  const handleDirectionChange = (next: InventoryAdjustmentDirection) => {
    if (running || next === direction) return;
    setDirection(next);
    resetResults();
    addLog('info', `Switched mode to ${next === 'INCREASE' ? 'Increase Inventory' : 'Decrease Inventory'}.`);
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
      addLog('info', `Imported ${res.rows.length} row(s) from "${res.fileName}".`);
    } catch (err: any) {
      const msg = err?.message || String(err);
      setImportError(msg);
      addLog('error', `CSV import failed: ${msg}`);
    }
  };

  const handleValidate = async () => {
    setValidating(true);
    setImportError('');
    setConfirmApply(false);
    setBatchResult(null);
    setRowResults({});
    addLog('info', `Validating ${rows.length} row(s)...`);
    try {
      const res = await rossConnectClient.validateDcInventoryWsBatch(direction, companyCode, rows);
      const map: Record<number, DcInventoryWsRowValidation> = {};
      let validCount = 0;
      let invalidCount = 0;
      res.forEach((v) => {
        map[v.rowIndex] = v;
        if (v.valid) validCount++;
        else invalidCount++;
      });
      setValidations(map);
      if (invalidCount === 0) {
        addLog('success', `Validation complete: all ${validCount} row(s) are valid.`);
      } else {
        addLog('warn', `Validation complete: ${validCount} valid, ${invalidCount} invalid.`);
      }
    } catch (err: any) {
      const msg = err?.message || String(err);
      setImportError(msg);
      addLog('error', `Validation error: ${msg}`);
    } finally {
      setValidating(false);
    }
  };

  const validationStats = useMemo(() => {
    const entries = Object.values(validations);
    const validatedCount = entries.length;
    const validCount = entries.filter((v) => v.valid).length;
    const invalidCount = entries.filter((v) => !v.valid).length;
    return {
      validatedCount,
      validCount,
      invalidCount,
      allValidated: validatedCount === rows.length && rows.length > 0,
    };
  }, [validations, rows.length]);

  const validRowsForApply = useMemo(() => {
    return rows.filter((_, i) => validations[i]?.valid);
  }, [rows, validations]);

  const handleApply = async () => {
    setConfirmApply(false);
    setRunning(true);
    setRowResults({});
    setBatchResult(null);
    setSelectedRowIdx(null);
    setDetailTab('activity');
    setProgress({ completed: 0, total: validRowsForApply.length });
    addLog(
      'info',
      `Starting ${direction === 'INCREASE' ? 'Increase' : 'Decrease'} batch for ${validRowsForApply.length} validated row(s)...`
    );
    try {
      const res = await rossConnectClient.executeDcInventoryWsBatch(config, direction, validRowsForApply);
      setBatchResult(res);
      const mapped: Record<number, DcInventoryWsRowResult> = {};
      res.rows.forEach((r) => {
        mapped[r.rowIndex] = r;
      });
      setRowResults(mapped);
      if (res.rows.length > 0) {
        setSelectedRowIdx(0);
      }
      addLog(
        res.failed === 0 && !res.cancelled ? 'success' : 'warn',
        `Batch finished in ${(res.durationMs / 1000).toFixed(2)}s — ${res.succeeded} succeeded, ${res.failed} failed${res.skipped > 0 ? `, ${res.skipped} skipped` : ''}${res.cancelled ? ' (cancelled)' : ''}.`
      );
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
    addLog('info', `Loaded ${failedInputs.length} failed row(s) for retry.`);
  };

  const handleCopy = async (kind: 'req' | 'res', text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(kind);
      window.setTimeout(() => setCopiedField(null), 1500);
    } catch (_) {}
  };

  const configured = isRossConnectConfigured(config);
  const selectedResult = selectedRowIdx !== null ? rowResults[selectedRowIdx] : null;
  const pct = progress.total > 0 ? Math.round((progress.completed / progress.total) * 100) : 0;

  return (
    <div className="p-5 flex flex-col gap-4 h-full min-h-0 overflow-hidden">
      {/* Page Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 shrink-0">
        <div>
          <h1 className="text-lg font-semibold text-foreground flex items-center gap-2">
            <ArrowUpDown className="w-5 h-5 text-sky-500" />
            Inventory Adjustment
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Import a CSV batch or enter rows manually, validate them, apply inventory adjustments, and inspect detailed results and logs.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-md border border-border bg-secondary/40 p-0.5">
            <button
              type="button"
              onClick={() => handleDirectionChange('INCREASE')}
              disabled={running}
              className={`px-3 py-1 rounded text-xs font-medium transition-colors cursor-pointer ${
                direction === 'INCREASE'
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              Increase Inventory
            </button>
            <button
              type="button"
              onClick={() => handleDirectionChange('DECREASE')}
              disabled={running}
              className={`px-3 py-1 rounded text-xs font-medium transition-colors cursor-pointer ${
                direction === 'DECREASE'
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              Decrease Inventory
            </button>
          </div>
          <Button size="sm" variant="outline" onClick={onOpenSettings} disabled={running} className="text-xs h-8">
            <Settings className="w-3.5 h-3.5 mr-1.5" />
            Connection Settings
          </Button>
        </div>
      </div>

      {!configured && (
        <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-300 flex items-center justify-between gap-2 text-xs shrink-0">
          <span>Connection settings are not configured yet. Please configure them before applying adjustments.</span>
          <Button size="sm" variant="outline" onClick={onOpenSettings} className="text-xs shrink-0 h-7">
            Configure
          </Button>
        </div>
      )}

      {/* Action Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg bg-card border border-border shrink-0">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="button" size="sm" variant="outline" onClick={handleImportCsv} disabled={running} className="h-8 text-xs">
            <Upload className="w-3.5 h-3.5 mr-1.5" />
            Import CSV
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => downloadCsv('inventory_adjustment_template.csv', dcInventoryWsTemplateCsv())}
            disabled={running}
            className="h-8 text-xs"
          >
            <Download className="w-3.5 h-3.5 mr-1.5" />
            Template
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={addRow} disabled={running} className="h-8 text-xs">
            <Plus className="w-3.5 h-3.5 mr-1.5" />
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
              addLog('info', 'Cleared adjustment grid.');
            }}
            disabled={running}
            className="h-8 text-xs text-muted-foreground"
          >
            Clear
          </Button>
          {fileName && (
            <Badge variant="secondary" className="ml-1 text-[11px] font-mono">
              {fileName} · {rows.length} row{rows.length === 1 ? '' : 's'}
            </Badge>
          )}
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={handleValidate}
            disabled={running || validating || rows.length === 0}
            className="h-8 text-xs"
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
            className="h-8 text-xs"
          >
            <Play className="w-3.5 h-3.5 mr-1.5" />
            Apply Valid Rows ({validRowsForApply.length})
          </Button>
        </div>
      </div>

      {importError && (
        <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs shrink-0">
          {importError}
        </div>
      )}

      {confirmApply && (
        <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/30 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-start gap-2 text-amber-800 dark:text-amber-300 text-xs">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">Confirm {direction === 'INCREASE' ? 'Inventory Increase' : 'Inventory Decrease'}</p>
              <p className="text-[11px]">
                This will apply <strong>{validRowsForApply.length}</strong> validated row(s) directly to inventory.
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

      {running && (
        <div className="p-3 rounded-lg bg-sky-500/10 border border-sky-500/30 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 flex-1 text-xs text-sky-700 dark:text-sky-300">
            <RefreshCw className="w-4 h-4 animate-spin shrink-0" />
            <span className="shrink-0">
              Processing row {progress.completed} of {progress.total} ({pct}%)
            </span>
            <div className="flex-1 h-1.5 rounded-full bg-sky-500/20 overflow-hidden max-w-sm">
              <div className="h-full bg-sky-500 transition-all" style={{ width: `${pct}%` }} />
            </div>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => rossConnectClient.cancelDcInventoryWsBatch()}
            className="h-7 text-xs shrink-0"
          >
            <Square className="w-3 h-3 mr-1" />
            Cancel
          </Button>
        </div>
      )}

      {batchResult && !running && (
        <div className="p-2.5 rounded-lg border border-border bg-card flex flex-wrap items-center justify-between gap-3 shrink-0 text-xs">
          <div className="flex items-center gap-4">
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

      {/* Main Editable Grid */}
      <div className="border border-border rounded-lg bg-card overflow-hidden flex-1 min-h-[220px] flex flex-col">
        <div className="overflow-auto flex-1">
          <table className="w-full text-xs border-collapse">
            <thead className="sticky top-0 bg-secondary z-10 border-b border-border">
              <tr className="text-left text-[11px] text-muted-foreground whitespace-nowrap">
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
                <th className="py-2 px-1.5 w-8"></th>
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
                    onClick={() => {
                      if (res) {
                        setSelectedRowIdx(idx);
                      }
                    }}
                    className={`${
                      isSelected
                        ? 'bg-sky-500/10'
                        : val && !val.valid
                          ? 'bg-rose-500/5'
                          : res?.outcome === 'info'
                            ? 'bg-emerald-500/5'
                            : res && res.outcome !== 'info'
                              ? 'bg-rose-500/5'
                              : ''
                    } ${res ? 'cursor-pointer' : ''}`}
                  >
                    <td className="py-1.5 px-2 font-mono text-muted-foreground">{idx + 1}</td>
                    <td className="py-1.5 px-1">
                      <Input
                        value={row.companyCode}
                        onChange={(e) => updateRow(idx, { companyCode: e.target.value })}
                        disabled={running}
                        className="h-7 text-xs font-mono w-16"
                      />
                    </td>
                    <td className="py-1.5 px-1">
                      <Input
                        value={row.division}
                        onChange={(e) => updateRow(idx, { division: e.target.value })}
                        disabled={running}
                        className="h-7 text-xs font-mono w-16"
                      />
                    </td>
                    <td className="py-1.5 px-1">
                      <Input
                        value={row.warehouse}
                        onChange={(e) => updateRow(idx, { warehouse: e.target.value })}
                        disabled={running}
                        className="h-7 text-xs font-mono w-20"
                      />
                    </td>
                    <td className="py-1.5 px-1">
                      <Input
                        value={row.movementCode}
                        onChange={(e) => updateRow(idx, { movementCode: e.target.value.toUpperCase() })}
                        disabled={running}
                        className="h-7 text-xs font-mono w-24"
                      />
                    </td>
                    <td className="py-1.5 px-1">
                      <Input
                        value={row.partCode}
                        onChange={(e) => updateRow(idx, { partCode: e.target.value })}
                        disabled={running}
                        className="h-7 text-xs font-mono w-32"
                      />
                    </td>
                    <td className="py-1.5 px-1">
                      <Input
                        value={row.icLotNumber}
                        onChange={(e) => updateRow(idx, { icLotNumber: e.target.value.toUpperCase() })}
                        disabled={running}
                        className="h-7 text-xs font-mono w-28"
                      />
                    </td>
                    <td className="py-1.5 px-1">
                      <Input
                        value={row.dcLicensePlateId}
                        onChange={(e) => updateRow(idx, { dcLicensePlateId: e.target.value.toUpperCase() })}
                        disabled={running}
                        className="h-7 text-xs font-mono w-36"
                      />
                    </td>
                    <td className="py-1.5 px-1">
                      <Input
                        value={row.binLocation}
                        onChange={(e) => updateRow(idx, { binLocation: e.target.value })}
                        disabled={running}
                        className="h-7 text-xs font-mono w-24"
                      />
                    </td>
                    <td className="py-1.5 px-1">
                      <DatePicker
                        value={row.manufacturingDate}
                        onChange={(manufacturingDate) => updateRow(idx, { manufacturingDate })}
                        disabled={running}
                        className="w-36"
                      />
                    </td>
                    <td className="py-1.5 px-1">
                      <Input
                        value={row.uom1}
                        onChange={(e) => updateRow(idx, { uom1: e.target.value.toUpperCase() })}
                        disabled={running}
                        className="h-7 text-xs font-mono w-16"
                      />
                    </td>
                    <td className="py-1.5 px-1">
                      <Input
                        value={row.quantity1}
                        onChange={(e) => updateRow(idx, { quantity1: e.target.value })}
                        disabled={running}
                        className="h-7 text-xs font-mono w-20"
                      />
                    </td>
                    <td className="py-1.5 px-1">
                      <Input
                        value={row.uom2}
                        onChange={(e) => updateRow(idx, { uom2: e.target.value.toUpperCase() })}
                        disabled={running}
                        className="h-7 text-xs font-mono w-16"
                      />
                    </td>
                    <td className="py-1.5 px-1">
                      <Input
                        value={row.quantity2}
                        onChange={(e) => updateRow(idx, { quantity2: e.target.value })}
                        disabled={running}
                        className="h-7 text-xs font-mono w-20"
                      />
                    </td>
                    <td className="py-1.5 px-2 min-w-[230px]">
                      {res ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedRowIdx(idx);
                            setDetailTab('messages');
                          }}
                          className="text-left flex items-start gap-1.5 hover:underline cursor-pointer"
                        >
                          {res.outcome === 'info' ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0 mt-0.5" />
                          ) : (
                            <XCircle className="w-3.5 h-3.5 text-rose-500 shrink-0 mt-0.5" />
                          )}
                          <span className="text-[11px] leading-tight">
                            {res.message}
                            {res.messages.length > 0 && (
                              <span className="ml-1 text-muted-foreground">({res.messages.length} msg)</span>
                            )}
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
                    <td className="py-1.5 px-1">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeRow(idx);
                        }}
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
        {validationStats.validatedCount > 0 && !running && !batchResult && (
          <div className="px-3 py-1.5 border-t border-border bg-secondary/40 flex items-center justify-between text-[11px]">
            <div className="flex items-center gap-4">
              <span>Total: <strong>{rows.length}</strong></span>
              <span className="text-emerald-600 dark:text-emerald-400">Valid: <strong>{validationStats.validCount}</strong></span>
              {validationStats.invalidCount > 0 && (
                <span className="text-rose-600 dark:text-rose-400">Invalid: <strong>{validationStats.invalidCount}</strong></span>
              )}
            </div>
            {validationStats.invalidCount > 0 && (
              <span className="text-muted-foreground">
                Fix invalid rows and re-validate, or apply only the valid rows.
              </span>
            )}
          </div>
        )}
      </div>

      {/* Activity Log & Row Details Panel */}
      <div className="border border-border rounded-lg bg-card flex flex-col shrink-0 h-56 overflow-hidden">
        <div className="flex items-center justify-between px-3 py-1.5 border-b border-border bg-secondary/40">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setDetailTab('activity')}
              className={`px-2.5 py-1 rounded text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                detailTab === 'activity'
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <Terminal className="w-3.5 h-3.5" />
              Activity Log ({logs.length})
            </button>
            <button
              type="button"
              onClick={() => setDetailTab('messages')}
              className={`px-2.5 py-1 rounded text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                detailTab === 'messages'
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <Info className="w-3.5 h-3.5" />
              Row Messages
              {selectedResult ? ` (Row ${selectedResult.rowIndex + 1}: ${selectedResult.messages.length})` : ''}
            </button>
            <button
              type="button"
              onClick={() => setDetailTab('payload')}
              className={`px-2.5 py-1 rounded text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                detailTab === 'payload'
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              Request / Response Details
            </button>
          </div>
          {detailTab === 'activity' && logs.length > 0 && (
            <button
              type="button"
              onClick={() => setLogs([])}
              className="text-[11px] text-muted-foreground hover:text-foreground cursor-pointer"
            >
              Clear Log
            </button>
          )}
        </div>

        <div className="flex-1 overflow-auto p-2.5 text-xs">
          {detailTab === 'activity' && (
            logs.length === 0 ? (
              <p className="text-muted-foreground text-[11px] p-1">
                No activity yet. Import a CSV or validate rows to see live logs here.
              </p>
            ) : (
              <div className="space-y-1 font-mono text-[11px]">
                {logs.map((entry) => (
                  <div key={entry.id} className="flex items-start gap-2">
                    <span className="text-muted-foreground shrink-0">[{entry.time}]</span>
                    <span
                      className={
                        entry.level === 'success'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : entry.level === 'warn'
                            ? 'text-amber-600 dark:text-amber-400'
                            : entry.level === 'error'
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-foreground'
                      }
                    >
                      {entry.text}
                    </span>
                  </div>
                ))}
                <div ref={logEndRef} />
              </div>
            )
          )}

          {detailTab === 'messages' && (
            !selectedResult ? (
              <p className="text-muted-foreground text-[11px] p-1">
                Select a processed row above to view all returned messages, generated LPN, and lot details.
              </p>
            ) : (
              <div className="space-y-2">
                {selectedResult.returnedRow && (
                  <div className="flex flex-wrap items-center gap-4 px-2.5 py-1.5 rounded bg-secondary/40 border border-border text-[11px]">
                    <span><strong>Row:</strong> {selectedResult.rowIndex + 1}</span>
                    <span><strong>Returned Lot:</strong> <span className="font-mono">{selectedResult.returnedRow.icLotNumber || '-'}</span></span>
                    <span><strong>Returned LPN:</strong> <span className="font-mono">{selectedResult.returnedRow.dcLicensePlateId || '-'}</span></span>
                    <span><strong>Bin:</strong> <span className="font-mono">{selectedResult.returnedRow.binLocation || '-'}</span></span>
                    <span><strong>Qty:</strong> <span className="font-mono">{selectedResult.returnedRow.quantity1 || '-'} {selectedResult.returnedRow.uom1 || ''}</span></span>
                    <span><strong>Time:</strong> <span className="font-mono">{(selectedResult.durationMs / 1000).toFixed(2)}s</span></span>
                  </div>
                )}
                {selectedResult.messages.length === 0 ? (
                  <p className="text-muted-foreground text-[11px] p-1">No detailed messages were returned for this row.</p>
                ) : (
                  <div className="divide-y divide-border/50 border border-border rounded">
                    {selectedResult.messages.map((m, i) => (
                      <div key={i} className="px-2.5 py-1.5 flex items-start gap-3 text-[11px]">
                        <span className="font-mono text-muted-foreground w-16 shrink-0">{m.number || '-'}</span>
                        <span
                          className={`font-mono w-12 shrink-0 ${
                            m.severity > 0 ? 'text-rose-500 font-semibold' : 'text-muted-foreground'
                          }`}
                        >
                          {m.severity > 0 ? 'ERROR' : 'INFO'}
                        </span>
                        <span className="text-foreground">{m.text}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )
          )}

          {detailTab === 'payload' && (
            !selectedResult ? (
              <p className="text-muted-foreground text-[11px] p-1">
                Select a processed row above to inspect its full request and response payload for troubleshooting.
              </p>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 h-full">
                <div className="flex flex-col min-h-0">
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[11px] font-semibold text-muted-foreground">Request Sent</span>
                    <button
                      type="button"
                      onClick={() => handleCopy('req', selectedResult.rawRequest)}
                      className="text-[11px] text-muted-foreground hover:text-foreground flex items-center gap-1 cursor-pointer"
                    >
                      {copiedField === 'req' ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                      {copiedField === 'req' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  <pre className="flex-1 overflow-auto p-2 rounded bg-secondary/40 border border-border font-mono text-[10px] whitespace-pre-wrap break-all">
                    {selectedResult.rawRequest || '(empty)'}
                  </pre>
                </div>
                <div className="flex flex-col min-h-0">
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[11px] font-semibold text-muted-foreground">Response Received</span>
                    <button
                      type="button"
                      onClick={() => handleCopy('res', selectedResult.rawResponse)}
                      className="text-[11px] text-muted-foreground hover:text-foreground flex items-center gap-1 cursor-pointer"
                    >
                      {copiedField === 'res' ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
                      {copiedField === 'res' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  <pre className="flex-1 overflow-auto p-2 rounded bg-secondary/40 border border-border font-mono text-[10px] whitespace-pre-wrap break-all">
                    {selectedResult.rawResponse || '(empty)'}
                  </pre>
                </div>
              </div>
            )
          )}
        </div>
      </div>
    </div>
  );
};
