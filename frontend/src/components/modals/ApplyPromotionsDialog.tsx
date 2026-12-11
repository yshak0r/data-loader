import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Percent,
  Play,
  FlaskConical,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Info,
  Search,
  Download,
  ChevronDown,
  ChevronRight,
  Settings,
  PowerOff,
  Square,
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
import { Label } from '../ui/label';
import {
  ApplyPromotionsRequest,
  ApplyPromotionsResult,
  PromotionJob,
  PromotionListItem,
  RossConnectConfig,
} from '../../types/dcloader';
import {
  DEACTIVATION_STATUS_LABELS,
  JOB_FINAL_STATUSES,
  JOB_STALE_SECONDS,
  isRossConnectConfigured,
  promotionLinesToCsv,
  promotionResultsToCsv,
  rossConnectClient,
} from '../../lib/rossConnectClient';
import { dbClient } from '../../lib/dbClient';

interface ApplyPromotionsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  config: RossConnectConfig;
  companyCode: string;
  onOpenSettings: () => void;
  onStart: (req: ApplyPromotionsRequest) => void;
  onComplete: (result: ApplyPromotionsResult) => void;
  onDeactivated?: (result: ApplyPromotionsResult) => void;
}

const STATUS_STYLES: Record<string, string> = {
  APPLIED: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  PARTIAL: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
  FAILED: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
  NOT_ACTIVE: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
  SKIPPED: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
  NO_RECORD: 'bg-muted text-muted-foreground border-border',
  SIMULATED: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30',
};

const OUTCOME_STYLES: Record<string, { cls: string; icon: React.ReactNode; label: string }> = {
  info: {
    cls: 'bg-emerald-500/10 border-emerald-500/30 text-emerald-800 dark:text-emerald-300',
    icon: <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />,
    label: 'Completed',
  },
  warn: {
    cls: 'bg-amber-500/10 border-amber-500/30 text-amber-800 dark:text-amber-300',
    icon: <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />,
    label: 'Completed with warnings',
  },
  fatal: {
    cls: 'bg-rose-500/10 border-rose-500/30 text-rose-800 dark:text-rose-300',
    icon: <XCircle className="w-4 h-4 shrink-0 mt-0.5" />,
    label: 'Ross reported an error',
  },
  error: {
    cls: 'bg-rose-500/10 border-rose-500/30 text-rose-800 dark:text-rose-300',
    icon: <XCircle className="w-4 h-4 shrink-0 mt-0.5" />,
    label: 'Call failed',
  },
};

export const ApplyPromotionsDialog: React.FC<ApplyPromotionsDialogProps> = ({
  open,
  onOpenChange,
  config,
  companyCode,
  onOpenSettings,
  onStart,
  onComplete,
  onDeactivated,
}) => {
  const [req, setReq] = useState<ApplyPromotionsRequest>({
    companyCode,
    programFrom: '',
    programTo: '',
    promotionFrom: '',
    promotionTo: '',
    simulate: true,
  });
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<ApplyPromotionsResult | null>(null);
  const [confirmLive, setConfirmLive] = useState(false);
  const [showMessages, setShowMessages] = useState(false);
  const [showRaw, setShowRaw] = useState(false);
  const [showLines, setShowLines] = useState(true);
  const [lineFilter, setLineFilter] = useState('');

  // Picker
  const [pickerOpen, setPickerOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [pickerRows, setPickerRows] = useState<PromotionListItem[]>([]);
  const [pickerLoading, setPickerLoading] = useState(false);
  const [pickerError, setPickerError] = useState('');

  // Deactivation (Ross Deactivate option through Ross Connect)
  const [deactOpen, setDeactOpen] = useState(false);
  const [deactAll, setDeactAll] = useState(false);
  const [deactCodes, setDeactCodes] = useState('');
  const [deactCheckOnly, setDeactCheckOnly] = useState(false);
  const [deactConfirm, setDeactConfirm] = useState(false);
  const [deactRunning, setDeactRunning] = useState(false);
  const [deactResult, setDeactResult] = useState<ApplyPromotionsResult | null>(null);

  // Background job (the service writes progress to the KAS_TP_PROMO_JOB* tables)
  const [job, setJob] = useState<PromotionJob | null>(null);
  const [jobError, setJobError] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const pollRef = useRef<{ jobId: string; msgAfter: number; messages: ApplyPromotionsResult['messages']; timer?: number; started: number } | null>(null);

  const stopPolling = () => {
    if (pollRef.current?.timer) window.clearTimeout(pollRef.current.timer);
    pollRef.current = null;
  };

  const finishJob = (res: ApplyPromotionsResult) => {
    stopPolling();
    setRunning(false);
    setCancelling(false);
    setResult(res);
    onComplete(res);
  };

  const poll = async () => {
    const st = pollRef.current;
    if (!st) return;
    try {
      const j = await rossConnectClient.getPromotionJob(st.jobId, st.msgAfter, false);
      if (pollRef.current !== st) return; // stopped meanwhile
      if (j) {
        setJobError('');
        if (j.result) {
          st.messages = [...st.messages, ...j.result.messages];
          st.msgAfter = j.lastMessageNo;
        }
        setJob(j);
        const elapsed = Date.now() - st.started;
        if (!j.found && j.callDone) {
          // the call returned without the service registering the job
          const msg = j.callError
            ? `Ross Connect call failed: ${j.callError}`
            : 'The service returned without recording the job. Deploy the updated TP_S_L_APPLY_PROMOTIONS / RS_APPLY_PROMOTIONS and run tp_apply_promotions_patch.dml.';
          finishJob({ ...errorJobResult(msg), durationMs: elapsed });
          return;
        }
        if (j.found && j.callDone && !JOB_FINAL_STATUSES.includes(j.status)) {
          // The call has returned but the service never closed the job: it
          // stopped inside the job steps. Show its answer (raw response) and
          // what was saved so far instead of waiting forever.
          const call = j.callResult;
          const saved = j.result;
          const why = call
            ? call.outcome === 'error' || call.outcome === 'fatal'
              ? `Service call ended with an error: ${call.message}`
              : `Service call ended (${call.message}) but the job row was left ${j.status}.`
            : `Service call ended but the job row was left ${j.status}.`;
          finishJob({
            ...(call ?? errorJobResult('')),
            outcome: 'error',
            message: `${why} Job ${j.jobId}: ${j.promosDone} of ${j.promosTotal} promotions saved. Check the raw SOAP response below.`,
            promotions: call?.promotions?.length ? call.promotions : saved?.promotions ?? [],
            messages: call?.messages?.length ? call.messages : st.messages,
            durationMs: elapsed,
          });
          return;
        }
        if (j.found && JOB_FINAL_STATUSES.includes(j.status)) {
          const full = await rossConnectClient.getPromotionJob(st.jobId, st.msgAfter, true);
          const res = (full?.result ?? j.result)!;
          st.messages = [...st.messages, ...(full?.result?.messages ?? [])];
          finishJob({ ...res, messages: st.messages, durationMs: elapsed, request: { ...req, jobId: st.jobId } });
          return;
        }
        if (j.result) setResult({ ...j.result, messages: st.messages, durationMs: elapsed });
      }
    } catch (err: any) {
      setJobError(err?.message || String(err));
    }
    if (pollRef.current === st) st.timer = window.setTimeout(poll, 3000);
  };

  const errorJobResult = (msg: string): ApplyPromotionsResult => ({
    outcome: 'error',
    errorOccurred: '',
    message: msg,
    simulate: req.simulate,
    request: req,
    promotions: [],
    lines: [],
    messages: [],
    summary: { total: 0, byStatus: {}, linesQualified: 0, linesApplied: 0, linesFailed: 0 },
    durationMs: 0,
    startedAt: '',
    rawRequest: '',
    rawResponse: '',
  });

  const attach = (jobId: string, startedMs: number) => {
    stopPolling();
    pollRef.current = { jobId, msgAfter: 0, messages: [], started: startedMs };
    setRunning(true);
    setResult(null);
    setJobError('');
    poll();
  };

  useEffect(() => {
    if (open) {
      setReq((r) => ({ ...r, companyCode: r.companyCode || companyCode }));
      setConfirmLive(false);
      // re-attach to a job still running on the server
      const co = (req.companyCode || companyCode || '').trim();
      if (co && !pollRef.current) {
        rossConnectClient
          .getLatestPromotionJob(co)
          .then((j) => {
            if (j && (j.status === 'RUNNING' || j.status === 'QUEUED') && !pollRef.current) {
              setReq((r) => ({ ...r, simulate: j.simulate }));
              setJob(j);
              attach(j.jobId, Date.now() - j.secondsSinceUpdate * 1000);
            }
          })
          .catch(() => undefined); // job tables not created yet
      }
    } else {
      stopPolling(); // the job keeps running on the server
      setRunning(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, companyCode]);

  useEffect(() => () => stopPolling(), []);

  const cancelJob = async () => {
    if (!job) return;
    setCancelling(true);
    try {
      await rossConnectClient.cancelPromotionJob(job.jobId);
      setJobError('');
    } catch (err: any) {
      setJobError(err?.message || String(err));
      setCancelling(false);
    }
  };

  const abandonJob = async () => {
    if (!job) return;
    try {
      await rossConnectClient.abandonPromotionJob(job.jobId);
      setJobError('');
      poll(); // picks up ABANDONED and closes the run
    } catch (err: any) {
      setJobError(err?.message || String(err));
    }
  };

  // Stop following the job in this dialog (the server row is unchanged).
  const detachJob = () => {
    stopPolling();
    setRunning(false);
    setCancelling(false);
    setJob(null);
    setResult(null);
  };

  const configured = isRossConnectConfigured(config);
  const blankPromoRange = !req.promotionFrom.trim() && !req.promotionTo.trim() && !req.programFrom.trim() && !req.programTo.trim();

  const set = (k: keyof ApplyPromotionsRequest, v: string | boolean) => {
    setReq((r) => ({ ...r, [k]: typeof v === 'string' ? v.toUpperCase() : v }));
    setConfirmLive(false);
  };

  const run = async (simulate: boolean) => {
    if (!simulate && blankPromoRange && !confirmLive) {
      setConfirmLive(true);
      return;
    }
    const call = { ...req, companyCode: req.companyCode.trim(), simulate };
    setReq(call);
    setRunning(true);
    setResult(null);
    setJob(null);
    setConfirmLive(false);
    onStart(call);
    try {
      const jobId = await rossConnectClient.startPromotionJob(config, call);
      attach(jobId, Date.now());
    } catch (err: any) {
      const res = errorJobResult(err?.message || String(err));
      setRunning(false);
      setResult({ ...res, simulate, request: call });
      onComplete({ ...res, simulate, request: call });
    }
  };

  const loadPicker = async () => {
    setPickerLoading(true);
    setPickerError('');
    try {
      setPickerRows(await rossConnectClient.listPromotions(req.companyCode.trim(), search.trim()));
    } catch (err: any) {
      setPickerError(err?.message || String(err));
      setPickerRows([]);
    }
    setPickerLoading(false);
  };

  const pick = (p: PromotionListItem) => {
    setReq((r) => ({
      ...r,
      programFrom: p.programId,
      programTo: p.programId,
      promotionFrom: p.promotionCode,
      promotionTo: p.promotionCode,
    }));
    setPickerOpen(false);
    setConfirmLive(false);
  };

  const parseCodes = (text: string) =>
    Array.from(new Set(text.split(/[\s,;]+/).map((c) => c.trim().toUpperCase()).filter(Boolean)));

  const toggleDeactivate = () => {
    const next = !deactOpen;
    setDeactOpen(next);
    setDeactConfirm(false);
    setDeactResult(null);
    // prefill with the promotion selected for the run (single code)
    if (next && !deactCodes && req.promotionFrom && req.promotionFrom === req.promotionTo) {
      setDeactCodes(req.promotionFrom);
    }
  };

  const runDeactivate = async () => {
    // a real deactivation needs a second click; a check does not
    if (!deactCheckOnly && !deactConfirm) {
      setDeactConfirm(true);
      setDeactResult(null);
      return;
    }
    setDeactConfirm(false);
    setDeactRunning(true);
    setDeactResult(null);
    const res = await rossConnectClient.deactivatePromotions(
      config,
      req.companyCode.trim(),
      deactAll ? 'ALL' : parseCodes(deactCodes),
      deactCheckOnly
    );
    setDeactRunning(false);
    setDeactResult(res);
    onDeactivated?.(res);
    if (pickerOpen) loadPicker();
  };

  const statusLabel = (s: string) => (s === '1' ? 'Active' : s === '0' ? 'Inactive' : s);

  const exportLinesCsv = async () => {
    if (!result) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    await dbClient.saveFileDialog(
      `promotion_lines_${result.simulate ? 'simulate' : 'live'}_${stamp}.csv`,
      promotionLinesToCsv(result)
    );
  };

  const exportCsv = async () => {
    if (!result) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    await dbClient.saveFileDialog(
      `promotions_${result.simulate ? 'simulate' : 'live'}_${stamp}.csv`,
      promotionResultsToCsv(result)
    );
  };

  const statusCounts = useMemo(
    () => (result ? Object.entries(result.summary.byStatus).sort((a, b) => b[1] - a[1]) : []),
    [result]
  );

  const filteredLines = useMemo(() => {
    if (!result) return [];
    const f = lineFilter.trim().toUpperCase();
    if (!f) return result.lines;
    return result.lines.filter((l) =>
      [l.promotionCode, l.orderNumber, l.customerNumber, l.partCode, l.warehouse, l.priceType]
        .some((v) => (v ?? '').toUpperCase().includes(f))
    );
  }, [result, lineFilter]);

  const lineTotals = useMemo(() => {
    const orders = new Set(filteredLines.map((l) => `${l.division}|${l.orderNumber}`));
    return {
      orders: orders.size,
      value: filteredLines.reduce((a, l) => a + (l.lineValue || 0), 0),
      current: filteredLines.reduce((a, l) => a + (l.currentDiscount || 0), 0),
      next: filteredLines.reduce((a, l) => a + (l.newDiscount || 0), 0),
    };
  }, [filteredLines]);

  const money = (n: number) => (n ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const qty = (n: number) => (n ?? 0).toLocaleString(undefined, { maximumFractionDigits: 3 });

  const outcome = result ? OUTCOME_STYLES[result.outcome] ?? OUTCOME_STYLES.error : null;

  return (
    <Dialog open={open} onOpenChange={(o) => !deactRunning && onOpenChange(o)}>
      <DialogContent className="max-w-4xl bg-card border-border p-6 max-h-[92vh] flex flex-col overflow-hidden">
        <DialogHeader className="space-y-1">
          <div className="flex items-center gap-2">
            <div className="w-9 h-9 rounded-lg bg-purple-500/10 border border-purple-500/30 flex items-center justify-center text-purple-600 dark:text-purple-400">
              <Percent className="w-5 h-5" />
            </div>
            <div className="flex-1">
              <DialogTitle className="text-base font-bold text-foreground">Apply Promotions</DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground">
                Runs <span className="font-mono">RS_APPLY_PROMOTIONS</span> through Ross Connect.
              </DialogDescription>
            </div>
            <Button variant="ghost" size="sm" className="text-xs" onClick={onOpenSettings} disabled={running}>
              <Settings className="w-3.5 h-3.5 mr-1" /> Connection
            </Button>
          </div>
        </DialogHeader>

        <div className="overflow-y-auto pr-1 space-y-3 my-2">
          {!configured && (
            <div className="p-3 rounded-lg border bg-amber-500/10 border-amber-500/30 text-amber-800 dark:text-amber-300 text-xs flex gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              Ross Connect is not configured. Open <b>Connection</b> and fill in host, username and application.
            </div>
          )}

          <div className="p-3 rounded-lg border bg-sky-500/5 border-sky-500/20 text-xs text-muted-foreground flex gap-2">
            <Info className="w-4 h-4 shrink-0 text-sky-500" />
            <span>
              Promotions are applied to <b>every open sales order</b> in the company that qualifies for the selected
              promotions — not only the orders from the last load. Simulate first to see which lines qualify and the
              discount each would get. Inactive promotions are simulated as if activated; nothing is saved.
            </span>
          </div>

          {/* Selection */}
          <div className="grid grid-cols-5 gap-3 items-end">
            <div className="space-y-1">
              <Label className="text-xs">Company</Label>
              <Input value={req.companyCode} onChange={(e) => set('companyCode', e.target.value)} className="h-8 text-xs font-mono" disabled={running} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Program From</Label>
              <Input value={req.programFrom} onChange={(e) => set('programFrom', e.target.value)} className="h-8 text-xs font-mono" disabled={running} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Program To</Label>
              <Input value={req.programTo} onChange={(e) => set('programTo', e.target.value)} className="h-8 text-xs font-mono" disabled={running} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Promotion From</Label>
              <Input value={req.promotionFrom} onChange={(e) => set('promotionFrom', e.target.value)} className="h-8 text-xs font-mono" disabled={running} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Promotion To</Label>
              <Input value={req.promotionTo} onChange={(e) => set('promotionTo', e.target.value)} className="h-8 text-xs font-mono" disabled={running} />
            </div>
          </div>
          <p className="text-[10px] text-muted-foreground">Blank ranges mean "all". Ranges are compared as text, the same as the Ross screen.</p>

          {/* Picker */}
          <div className="border border-border rounded-lg">
            <button
              type="button"
              className="w-full flex items-center gap-1 px-3 py-2 text-xs font-medium text-left hover:bg-muted/50"
              onClick={() => {
                const next = !pickerOpen;
                setPickerOpen(next);
                if (next && pickerRows.length === 0) loadPicker();
              }}
              disabled={running}
            >
              {pickerOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              Pick a promotion from TP_PROMOTIONS
            </button>
            {pickerOpen && (
              <div className="px-3 pb-3 space-y-2">
                <div className="flex gap-2">
                  <Input
                    placeholder="Search program, code or description"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && loadPicker()}
                    className="h-8 text-xs"
                  />
                  <Button variant="outline" size="sm" className="text-xs" onClick={loadPicker} disabled={pickerLoading}>
                    {pickerLoading ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                  </Button>
                </div>
                {pickerError && <p className="text-xs text-rose-600">{pickerError}</p>}
                <div className="max-h-48 overflow-y-auto border border-border rounded">
                  <table className="w-full text-xs">
                    <thead className="bg-muted/50 sticky top-0">
                      <tr className="text-left">
                        <th className="px-2 py-1">Program</th>
                        <th className="px-2 py-1">Promotion</th>
                        <th className="px-2 py-1">Description</th>
                        <th className="px-2 py-1">Status</th>
                        <th className="px-2 py-1">Effective</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pickerRows.map((p) => (
                        <tr
                          key={`${p.programId}|${p.promotionCode}`}
                          className="border-t border-border hover:bg-purple-500/10 cursor-pointer"
                          onClick={() => pick(p)}
                        >
                          <td className="px-2 py-1 font-mono">{p.programId}</td>
                          <td className="px-2 py-1 font-mono">{p.promotionCode}</td>
                          <td className="px-2 py-1">{p.description}</td>
                          <td className="px-2 py-1">{statusLabel(p.status)}</td>
                          <td className="px-2 py-1 whitespace-nowrap">
                            {p.effectiveStart} → {p.effectiveEnd}
                          </td>
                        </tr>
                      ))}
                      {!pickerLoading && pickerRows.length === 0 && (
                        <tr>
                          <td colSpan={5} className="px-2 py-3 text-center text-muted-foreground">
                            No promotions found.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>

          {/* Deactivate (Ross Deactivate option) */}
          <div className="border border-border rounded-lg">
            <button
              type="button"
              className="w-full flex items-center gap-1 px-3 py-2 text-xs font-medium text-left hover:bg-muted/50"
              onClick={toggleDeactivate}
              disabled={running || deactRunning}
            >
              {deactOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              Deactivate promotions
            </button>
            {deactOpen && (
              <div className="px-3 pb-3 space-y-2 text-xs">
                <div className="flex flex-wrap items-center gap-4">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      checked={!deactAll}
                      onChange={() => {
                        setDeactAll(false);
                        setDeactConfirm(false);
                      }}
                      disabled={deactRunning}
                    />
                    Selected promotion code(s)
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="radio"
                      checked={deactAll}
                      onChange={() => {
                        setDeactAll(true);
                        setDeactConfirm(false);
                      }}
                      disabled={deactRunning}
                    />
                    All promotions in company {req.companyCode || '?'}
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer ml-auto">
                    <input
                      type="checkbox"
                      checked={deactCheckOnly}
                      onChange={(e) => {
                        setDeactCheckOnly(e.target.checked);
                        setDeactConfirm(false);
                      }}
                      disabled={deactRunning}
                    />
                    Check only (no changes)
                  </label>
                </div>
                {!deactAll && (
                  <Input
                    placeholder="Promotion code(s), separated by comma or space, e.g. TEST2, TEST3"
                    value={deactCodes}
                    onChange={(e) => {
                      setDeactCodes(e.target.value.toUpperCase());
                      setDeactConfirm(false);
                    }}
                    className="h-8 text-xs font-mono"
                    disabled={deactRunning}
                  />
                )}
                <p className="text-[10px] text-muted-foreground">
                  Same as the Deactivate option of the Ross promotions screen: an active promotion that is still in use on
                  open orders, invoices or credit notes is not deactivated. The promotion and its customer/product
                  associations are set inactive.
                </p>

                {deactConfirm && (
                  <div className="p-2 rounded border bg-rose-500/10 border-rose-500/30 text-rose-800 dark:text-rose-300 flex gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>
                      {deactAll ? (
                        <>
                          Deactivate <b>all</b> promotions of company {req.companyCode}?
                        </>
                      ) : (
                        <>
                          Deactivate <b>{parseCodes(deactCodes).join(', ')}</b>?
                        </>
                      )}{' '}
                      Click <b>Confirm Deactivate</b> to continue.
                    </span>
                  </div>
                )}

                {deactRunning && (
                  <div className="p-2 rounded border border-border flex items-center gap-2 text-muted-foreground">
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    {deactCheckOnly ? 'Checking' : 'Deactivating'} promotions...
                  </div>
                )}

                {deactResult && (
                  <div className="space-y-2">
                    <div
                      className={`p-2 rounded border flex gap-2 ${
                        deactResult.outcome === 'info'
                          ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-800 dark:text-emerald-300'
                          : deactResult.outcome === 'warn'
                          ? 'bg-amber-500/10 border-amber-500/30 text-amber-800 dark:text-amber-300'
                          : 'bg-rose-500/10 border-rose-500/30 text-rose-800 dark:text-rose-300'
                      }`}
                    >
                      {deactResult.outcome === 'info' ? (
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                      ) : deactResult.outcome === 'warn' ? (
                        <AlertTriangle className="w-4 h-4 shrink-0" />
                      ) : (
                        <XCircle className="w-4 h-4 shrink-0" />
                      )}
                      <span className="break-words">{deactResult.message}</span>
                    </div>
                    {deactResult.promotions.length > 0 && (
                      <div className="max-h-48 overflow-y-auto border border-border rounded">
                        <table className="w-full text-xs">
                          <thead className="bg-muted/50 sticky top-0">
                            <tr className="text-left">
                              <th className="px-2 py-1">Program</th>
                              <th className="px-2 py-1">Promotion</th>
                              <th className="px-2 py-1">Description</th>
                              <th className="px-2 py-1">Result</th>
                              <th className="px-2 py-1">Reason</th>
                            </tr>
                          </thead>
                          <tbody>
                            {deactResult.promotions.map((p, i) => (
                              <tr key={`${p.programId}|${p.promotionCode}|${i}`} className="border-t border-border">
                                <td className="px-2 py-1 font-mono">{p.programId}</td>
                                <td className="px-2 py-1 font-mono">{p.promotionCode}</td>
                                <td className="px-2 py-1">{p.description}</td>
                                <td className="px-2 py-1">
                                  <span
                                    className={`px-1.5 py-0.5 rounded border ${
                                      p.applyStatus === 'DISABLED'
                                        ? STATUS_STYLES.APPLIED
                                        : p.applyStatus === 'SIMULATED'
                                        ? STATUS_STYLES.SIMULATED
                                        : p.applyStatus === 'INACTIVE'
                                        ? STATUS_STYLES.NO_RECORD
                                        : STATUS_STYLES.FAILED
                                    }`}
                                  >
                                    {DEACTIVATION_STATUS_LABELS[p.applyStatus] ?? p.applyStatus}
                                  </span>
                                </td>
                                <td className="px-2 py-1">{p.applyStatusDesc}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}

                <div className="flex justify-end gap-2">
                  {deactConfirm && (
                    <Button variant="ghost" size="sm" className="text-xs" onClick={() => setDeactConfirm(false)}>
                      Cancel
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant={deactCheckOnly ? 'outline' : 'destructive'}
                    className="text-xs"
                    onClick={runDeactivate}
                    disabled={
                      running ||
                      deactRunning ||
                      !configured ||
                      !req.companyCode.trim() ||
                      (!deactAll && parseCodes(deactCodes).length === 0)
                    }
                  >
                    {deactRunning ? (
                      <RefreshCw className="w-3.5 h-3.5 mr-1 animate-spin" />
                    ) : (
                      <PowerOff className="w-3.5 h-3.5 mr-1" />
                    )}
                    {deactCheckOnly ? 'Check' : deactConfirm ? 'Confirm Deactivate' : 'Deactivate'}
                  </Button>
                </div>
              </div>
            )}
          </div>

          {confirmLive && (
            <div className="p-3 rounded-lg border bg-rose-500/10 border-rose-500/30 text-rose-800 dark:text-rose-300 text-xs flex gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              No program or promotion range is set. A live run will apply <b>all</b> promotions to all open orders in
              company {req.companyCode || '?'}. Click <b>Apply Live</b> again to confirm.
            </div>
          )}

          {running && (
            <div className="p-3 rounded-lg border border-border text-xs space-y-2">
              <div className="flex items-center gap-2 text-muted-foreground">
                <RefreshCw className="w-4 h-4 animate-spin" />
                <span className="flex-1">
                  {req.simulate ? 'Simulating' : 'Applying'} promotions on the server
                  {job?.found
                    ? ` — ${job.promosDone} of ${job.promosTotal} done${job.currentPromotion ? `, last: ${job.currentPromotion}` : ''}`
                    : ' — waiting for the service to start the job…'}
                  {job?.cancelRequested && ' — cancel requested, stopping after the current promotion'}
                </span>
                {job?.found && (
                  <Button variant="outline" size="sm" className="h-7 text-xs" onClick={cancelJob} disabled={cancelling || job.cancelRequested}>
                    <Square className="w-3 h-3 mr-1" /> {cancelling || job.cancelRequested ? 'Cancelling…' : 'Cancel'}
                  </Button>
                )}
              </div>
              {job?.found && job.promosTotal > 0 && (
                <div className="h-1.5 rounded bg-muted overflow-hidden">
                  <div className="h-full bg-purple-600 transition-all" style={{ width: `${Math.min(100, (job.promosDone / job.promosTotal) * 100)}%` }} />
                </div>
              )}
              <div className="text-[11px] text-muted-foreground">
                Job {job?.jobId ?? '…'}. The run continues on the server if you close this dialog; reopen it to follow the progress.
              </div>
              {job?.found && job.secondsSinceUpdate > JOB_STALE_SECONDS && (
                <div className="flex items-center gap-2 text-amber-600 dark:text-amber-400">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span className="flex-1">
                    No progress for {Math.round(job.secondsSinceUpdate / 60)} min. A single large promotion can take this long; if the
                    Connect service was restarted, mark the job abandoned.
                  </span>
                  <Button variant="outline" size="sm" className="h-7 text-xs" onClick={abandonJob}>
                    Mark abandoned
                  </Button>
                </div>
              )}
              {jobError && <div className="text-red-600 dark:text-red-400">{jobError}</div>}
              <div className="flex justify-end">
                <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={detachJob}>
                  Stop following this job
                </Button>
              </div>
            </div>
          )}

          {/* Results */}
          {result && outcome && !running && (
            <div className="space-y-3">
              <div className={`p-3 rounded-lg border text-xs flex gap-2 ${outcome.cls}`}>
                {outcome.icon}
                <div className="space-y-0.5">
                  <div className="font-semibold">
                    {outcome.label} — {result.simulate ? 'Simulation' : 'Live run'}
                    {result.durationMs > 0 && <span className="font-normal opacity-70"> ({(result.durationMs / 1000).toFixed(1)} s)</span>}
                  </div>
                  <div className="whitespace-pre-wrap break-words">{result.message}</div>
                </div>
              </div>

              {result.promotions.length > 0 && (
                <>
                  <div className="flex flex-wrap gap-2 text-xs">
                    {statusCounts.map(([s, n]) => (
                      <span key={s} className={`px-2 py-0.5 rounded border ${STATUS_STYLES[s] ?? STATUS_STYLES.NO_RECORD}`}>
                        {s}: {n}
                      </span>
                    ))}
                    <span className="px-2 py-0.5 rounded border border-border">
                      Lines qualified {result.summary.linesQualified} · applied {result.summary.linesApplied} · failed{' '}
                      {result.summary.linesFailed}
                    </span>
                  </div>
                  <div className="max-h-64 overflow-y-auto border border-border rounded">
                    <table className="w-full text-xs">
                      <thead className="bg-muted/50 sticky top-0">
                        <tr className="text-left">
                          <th className="px-2 py-1">Program</th>
                          <th className="px-2 py-1">Promotion</th>
                          <th className="px-2 py-1">Description</th>
                          <th className="px-2 py-1">Status</th>
                          <th className="px-2 py-1 text-right">Qual.</th>
                          <th className="px-2 py-1 text-right">Appl.</th>
                          <th className="px-2 py-1 text-right">Fail</th>
                          <th className="px-2 py-1">Reason</th>
                        </tr>
                      </thead>
                      <tbody>
                        {result.promotions.map((p, i) => (
                          <tr key={`${p.programId}|${p.promotionCode}|${i}`} className="border-t border-border">
                            <td className="px-2 py-1 font-mono">{p.programId}</td>
                            <td className="px-2 py-1 font-mono">{p.promotionCode}</td>
                            <td className="px-2 py-1">{p.description}</td>
                            <td className="px-2 py-1">
                              <span className={`px-1.5 py-0.5 rounded border ${STATUS_STYLES[p.applyStatus] ?? STATUS_STYLES.NO_RECORD}`}>
                                {p.applyStatus}
                              </span>
                            </td>
                            <td className="px-2 py-1 text-right">{p.linesQualified}</td>
                            <td className="px-2 py-1 text-right">{p.linesApplied}</td>
                            <td className="px-2 py-1 text-right">{p.linesFailed}</td>
                            <td className="px-2 py-1">{p.applyStatusDesc}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}

              {result.lines.length > 0 && (
                <div className="border border-border rounded-lg">
                  <button
                    type="button"
                    className="w-full flex items-center gap-1 px-3 py-2 text-xs font-medium text-left hover:bg-muted/50"
                    onClick={() => setShowLines(!showLines)}
                  >
                    {showLines ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                    {result.simulate ? 'Qualified order lines (preview)' : 'Processed order lines'} ({result.lines.length})
                  </button>
                  {showLines && (
                    <div className="px-3 pb-3 space-y-2">
                      <div className="flex items-center gap-2">
                        <Input
                          placeholder="Filter by promotion, order, customer, product, warehouse or price type"
                          value={lineFilter}
                          onChange={(e) => setLineFilter(e.target.value)}
                          className="h-8 text-xs"
                        />
                        <Button variant="outline" size="sm" className="text-xs shrink-0" onClick={exportLinesCsv}>
                          <Download className="w-3.5 h-3.5 mr-1" /> Lines CSV
                        </Button>
                      </div>
                      <div className="flex flex-wrap gap-2 text-xs">
                        <span className="px-2 py-0.5 rounded border border-border">{filteredLines.length} line(s)</span>
                        <span className="px-2 py-0.5 rounded border border-border">{lineTotals.orders} order(s)</span>
                        <span className="px-2 py-0.5 rounded border border-border">Line value {money(lineTotals.value)}</span>
                        <span className="px-2 py-0.5 rounded border border-border">Current discount {money(lineTotals.current)}</span>
                        <span className="px-2 py-0.5 rounded border border-purple-500/30 text-purple-700 dark:text-purple-300">
                          New discount {money(lineTotals.next)}
                        </span>
                      </div>
                      <div className="max-h-72 overflow-auto border border-border rounded">
                        <table className="w-full text-xs whitespace-nowrap">
                          <thead className="bg-muted/50 sticky top-0">
                            <tr className="text-left">
                              <th className="px-2 py-1">Promotion</th>
                              <th className="px-2 py-1">Order</th>
                              <th className="px-2 py-1 text-right">Line</th>
                              <th className="px-2 py-1">Customer</th>
                              <th className="px-2 py-1">Whse</th>
                              <th className="px-2 py-1">Product</th>
                              <th className="px-2 py-1">Price Type</th>
                              <th className="px-2 py-1 text-right">Qty</th>
                              <th className="px-2 py-1 text-right">Price</th>
                              <th className="px-2 py-1 text-right">Line Value</th>
                              <th className="px-2 py-1 text-right">Current Disc.</th>
                              <th className="px-2 py-1 text-right">New Disc.</th>
                              <th className="px-2 py-1 text-right">Tax</th>
                            </tr>
                          </thead>
                          <tbody>
                            {filteredLines.map((l, i) => (
                              <tr key={`${l.promotionCode}|${l.division}|${l.orderNumber}|${l.orderLineNumber}|${i}`} className="border-t border-border">
                                <td className="px-2 py-1 font-mono">{l.promotionCode}</td>
                                <td className="px-2 py-1 font-mono">{l.orderNumber}</td>
                                <td className="px-2 py-1 text-right">{l.orderLineNumber}</td>
                                <td className="px-2 py-1 font-mono">{l.customerNumber}</td>
                                <td className="px-2 py-1">{l.warehouse}</td>
                                <td className="px-2 py-1 font-mono">{l.partCode}</td>
                                <td className="px-2 py-1">{l.priceType}</td>
                                <td className="px-2 py-1 text-right">{qty(l.orderQuantity)} {l.unitSales}</td>
                                <td className="px-2 py-1 text-right">{money(l.salesPrice)}</td>
                                <td className="px-2 py-1 text-right">{money(l.lineValue)}</td>
                                <td className="px-2 py-1 text-right">{money(l.currentDiscount)}</td>
                                <td className={`px-2 py-1 text-right ${l.newDiscount > 0 ? 'text-purple-700 dark:text-purple-300 font-medium' : 'text-muted-foreground'}`}>
                                  {money(l.newDiscount)}
                                </td>
                                <td className="px-2 py-1 text-right">{money(l.lineTax)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {result.messages.length > 0 && (
                <div className="border border-border rounded-lg">
                  <button
                    type="button"
                    className="w-full flex items-center gap-1 px-3 py-2 text-xs font-medium text-left hover:bg-muted/50"
                    onClick={() => setShowMessages(!showMessages)}
                  >
                    {showMessages ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                    Ross messages ({result.messages.length})
                  </button>
                  {showMessages && (
                    <ul className="px-3 pb-3 space-y-1 text-xs font-mono">
                      {result.messages.map((m, i) => (
                        <li key={i}>
                          <span className="text-muted-foreground">{m.number || '—'}</span> {m.text}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              <div className="border border-border rounded-lg">
                <button
                  type="button"
                  className="w-full flex items-center gap-1 px-3 py-2 text-xs font-medium text-left hover:bg-muted/50"
                  onClick={() => setShowRaw(!showRaw)}
                >
                  {showRaw ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                  Raw SOAP request / response
                </button>
                {showRaw && (
                  <div className="px-3 pb-3 space-y-2">
                    <pre className="text-[10px] bg-muted/40 p-2 rounded max-h-40 overflow-auto whitespace-pre-wrap break-all">{result.rawRequest || '(none)'}</pre>
                    <pre className="text-[10px] bg-muted/40 p-2 rounded max-h-40 overflow-auto whitespace-pre-wrap break-all">{result.rawResponse || '(none)'}</pre>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        <DialogFooter className="flex items-center gap-2 pt-2 border-t border-border">
          {result && result.promotions.length > 0 && (
            <Button variant="ghost" size="sm" className="text-xs mr-auto" onClick={exportCsv} disabled={running}>
              <Download className="w-3.5 h-3.5 mr-1" /> Export CSV
            </Button>
          )}
          <Button variant="outline" size="sm" className="text-xs" onClick={() => onOpenChange(false)} disabled={deactRunning}>
            {running ? 'Close (keeps running)' : 'Close'}
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="text-xs"
            onClick={() => run(true)}
            disabled={running || !configured || !req.companyCode.trim()}
          >
            <FlaskConical className="w-3.5 h-3.5 mr-1" /> {result && !result.simulate ? 'Simulate Again' : 'Simulate'}
          </Button>
          <Button
            size="sm"
            className="text-xs bg-purple-600 hover:bg-purple-700 text-white"
            onClick={() => run(false)}
            disabled={running || !configured || !req.companyCode.trim()}
          >
            <Play className="w-3.5 h-3.5 mr-1" />
            {confirmLive ? 'Confirm Apply Live' : result?.simulate ? 'Run Live With This Selection' : 'Apply Live'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
