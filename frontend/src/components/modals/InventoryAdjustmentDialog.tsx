import React, { useEffect, useState } from 'react';
import {
  ArrowUpDown,
  Plus,
  Trash2,
  Play,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  ChevronDown,
  ChevronRight,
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
import { Label } from '../ui/label';
import {
  InventoryAdjustmentControl,
  InventoryAdjustmentDirection,
  InventoryAdjustmentLine,
  InventoryAdjustmentRequest,
  InventoryAdjustmentResult,
  RossConnectConfig,
} from '../../types/dcloader';
import { isRossConnectConfigured, rossConnectClient } from '../../lib/rossConnectClient';

interface InventoryAdjustmentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  config: RossConnectConfig;
  companyCode: string;
  onOpenSettings: () => void;
  onStart?: (req: InventoryAdjustmentRequest) => void;
  onComplete?: (result: InventoryAdjustmentResult) => void;
}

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

function emptyLine(seq: number): InventoryAdjustmentLine {
  return {
    sequenceLinkNumber: String(seq),
    lineNumber: '',
    warehouse: '',
    partCode: '',
    icStatusCode: 'QOH',
    icLotNumber: '',
    binLocation: '',
    mhNumber: '',
    uom1: '',
    quantity1: '',
    uom2: '',
    quantity2: '',
    unitCost: '',
    creationDate: '',
    manufacturingDate: '',
    expiryDate: '',
    bestBeforeDate: '',
    icRetestDate: '',
    icVendorLotNumber: '',
    qualityDocNbr: '',
    creditCode: '',
    creditAcc: '',
    debitCode: '',
    debitAcc: '',
  };
}

export const InventoryAdjustmentDialog: React.FC<InventoryAdjustmentDialogProps> = ({
  open,
  onOpenChange,
  config,
  companyCode,
  onOpenSettings,
  onStart,
  onComplete,
}) => {
  const [direction, setDirection] = useState<InventoryAdjustmentDirection>('INCREASE');
  const [control, setControl] = useState<InventoryAdjustmentControl>({
    companyCode,
    movementCode: 'ADDQTY',
    transNumber: '',
    movementDate: '',
    transactionDescription: '',
    costCenter: '',
    division: '',
  });
  const [lines, setLines] = useState<InventoryAdjustmentLine[]>([emptyLine(1)]);
  const [running, setRunning] = useState(false);
  const [confirmExecute, setConfirmExecute] = useState(false);
  const [result, setResult] = useState<InventoryAdjustmentResult | null>(null);
  const [showAdvancedHeader, setShowAdvancedHeader] = useState(false);
  const [showMessages, setShowMessages] = useState(true);
  const [showRaw, setShowRaw] = useState(false);

  useEffect(() => {
    if (open && companyCode) {
      setControl((prev) => (prev.companyCode ? prev : { ...prev, companyCode }));
    }
  }, [open, companyCode]);

  const handleDirectionChange = (next: InventoryAdjustmentDirection) => {
    setDirection(next);
    setConfirmExecute(false);
    setControl((prev) => {
      const code = prev.movementCode.trim().toUpperCase();
      if (next === 'INCREASE' && (code === '' || code === 'SUBQTY')) {
        return { ...prev, movementCode: 'ADDQTY' };
      }
      if (next === 'DECREASE' && (code === '' || code === 'ADDQTY')) {
        return { ...prev, movementCode: 'SUBQTY' };
      }
      return prev;
    });
  };

  const updateLine = (index: number, patch: Partial<InventoryAdjustmentLine>) => {
    setLines((prev) => prev.map((l, i) => (i === index ? { ...l, ...patch } : l)));
  };

  const addLine = () => {
    setLines((prev) => [...prev, emptyLine(prev.length + 1)]);
  };

  const removeLine = (index: number) => {
    setLines((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== index)));
  };

  const configured = isRossConnectConfigured(config);
  const canSubmit =
    configured &&
    !running &&
    control.companyCode.trim() !== '' &&
    control.movementCode.trim() !== '' &&
    lines.length > 0 &&
    lines.every(
      (l) =>
        l.warehouse.trim() !== '' &&
        l.partCode.trim() !== '' &&
        l.icStatusCode.trim() !== '' &&
        l.uom1.trim() !== '' &&
        Number(l.quantity1) > 0
    );

  const handleExecute = async () => {
    const req: InventoryAdjustmentRequest = {
      direction,
      control: {
        ...control,
        companyCode: control.companyCode.trim(),
        movementCode: control.movementCode.trim().toUpperCase(),
      },
      lines,
      chars: [],
    };
    setConfirmExecute(false);
    setRunning(true);
    setResult(null);
    onStart?.(req);
    const res = await rossConnectClient.executeInventoryAdjustmentV2(config, req);
    setResult(res);
    setRunning(false);
    onComplete?.(res);
  };

  const outcomeStyle = result ? OUTCOME_STYLES[result.outcome] ?? OUTCOME_STYLES.error : null;

  return (
    <Dialog open={open} onOpenChange={(o) => !running && onOpenChange(o)}>
      <DialogContent className="sm:max-w-[920px] max-h-[90vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center justify-between gap-2 text-base pr-6">
            <span className="flex items-center gap-2">
              <ArrowUpDown className="w-4 h-4 text-sky-500" />
              Inventory Increase / Decrease V2 (Ross Connect)
            </span>
            <Button
              size="sm"
              variant="ghost"
              onClick={onOpenSettings}
              disabled={running}
              className="text-xs h-7 px-2"
            >
              <Settings className="w-3.5 h-3.5 mr-1" />
              Ross Connect Settings
            </Button>
          </DialogTitle>
          <DialogDescription className="text-xs">
            Calls <span className="font-mono text-foreground">{direction === 'INCREASE' ? 'RS_INCR_INVENTORY_V2' : 'RS_DECR_INVENTORY_V2'}</span>{' '}
            via Ross Connect <span className="font-mono text-foreground">ExecuteXML</span>. Supports{' '}
            <span className="font-mono text-foreground">ADDQTY</span> / <span className="font-mono text-foreground">SUBQTY</span> and user-defined single-operator movements.
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto space-y-4 pr-1 text-xs">
          {!configured && (
            <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-300 flex items-center justify-between gap-2">
              <span>Ross Connect endpoint, host, username, or application is not configured yet.</span>
              <Button size="sm" variant="outline" onClick={onOpenSettings} className="text-xs shrink-0">
                Configure
              </Button>
            </div>
          )}

          {/* Direction Switch */}
          <div className="flex items-center justify-between gap-3 p-2.5 rounded-lg bg-secondary/40 border border-border">
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant={direction === 'INCREASE' ? 'default' : 'outline'}
                onClick={() => handleDirectionChange('INCREASE')}
                disabled={running}
                className="text-xs h-7"
              >
                Increase (RS_INCR_INVENTORY_V2)
              </Button>
              <Button
                type="button"
                size="sm"
                variant={direction === 'DECREASE' ? 'default' : 'outline'}
                onClick={() => handleDirectionChange('DECREASE')}
                disabled={running}
                className="text-xs h-7"
              >
                Decrease (RS_DECR_INVENTORY_V2)
              </Button>
            </div>
            <span className="text-[11px] text-muted-foreground">
              {direction === 'DECREASE'
                ? 'QC and QR statuses are not supported on V2 decrease.'
                : 'Supports QOH, QC, QR, and user-defined statuses.'}
            </span>
          </div>

          {/* Control Header */}
          <div className="p-3 rounded-lg border border-border space-y-3">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-foreground">
                Control Header ({direction === 'INCREASE' ? 'RS_INCR_INVENTORY_CONTROL_V2' : 'RS_DECR_INVENTORY_CONTROL_V2'})
              </span>
              <button
                type="button"
                onClick={() => setShowAdvancedHeader((v) => !v)}
                className="text-[11px] text-muted-foreground hover:text-foreground flex items-center gap-1"
              >
                {showAdvancedHeader ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                Optional header fields
              </button>
            </div>

            <div className="grid grid-cols-4 gap-3">
              <div>
                <Label className="text-[11px]">Company Code *</Label>
                <Input
                  value={control.companyCode}
                  onChange={(e) => setControl({ ...control, companyCode: e.target.value })}
                  placeholder="e.g. 1"
                  disabled={running}
                  className="h-8 text-xs mt-1 font-mono"
                />
              </div>
              <div>
                <Label className="text-[11px]">Movement Code *</Label>
                <Input
                  value={control.movementCode}
                  onChange={(e) => setControl({ ...control, movementCode: e.target.value.toUpperCase() })}
                  placeholder={direction === 'INCREASE' ? 'ADDQTY or user code' : 'SUBQTY or user code'}
                  disabled={running}
                  className="h-8 text-xs mt-1 font-mono"
                />
              </div>
              <div>
                <Label className="text-[11px]">Movement Date</Label>
                <Input
                  value={control.movementDate}
                  onChange={(e) => setControl({ ...control, movementDate: e.target.value })}
                  placeholder="YYYY-MM-DD"
                  disabled={running}
                  className="h-8 text-xs mt-1 font-mono"
                />
              </div>
              <div>
                <Label className="text-[11px]">Trans Number (Manual only)</Label>
                <Input
                  value={control.transNumber}
                  onChange={(e) => setControl({ ...control, transNumber: e.target.value })}
                  placeholder="Blank for auto"
                  disabled={running}
                  className="h-8 text-xs mt-1 font-mono"
                />
              </div>
            </div>

            {showAdvancedHeader && (
              <div className="grid grid-cols-3 gap-3 pt-1">
                <div>
                  <Label className="text-[11px]">Description</Label>
                  <Input
                    value={control.transactionDescription}
                    onChange={(e) => setControl({ ...control, transactionDescription: e.target.value })}
                    disabled={running}
                    className="h-8 text-xs mt-1"
                  />
                </div>
                <div>
                  <Label className="text-[11px]">Cost Center</Label>
                  <Input
                    value={control.costCenter}
                    onChange={(e) => setControl({ ...control, costCenter: e.target.value })}
                    disabled={running}
                    className="h-8 text-xs mt-1 font-mono"
                  />
                </div>
                <div>
                  <Label className="text-[11px]">Division</Label>
                  <Input
                    value={control.division}
                    onChange={(e) => setControl({ ...control, division: e.target.value })}
                    disabled={running}
                    className="h-8 text-xs mt-1 font-mono"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Lines Table */}
          <div className="p-3 rounded-lg border border-border space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-foreground">
                Lines ({direction === 'INCREASE' ? 'RS_INCREASE_INVENTORY_LINES' : 'RS_DECREASE_INVENTORY_LINES'})
              </span>
              <Button type="button" size="sm" variant="outline" onClick={addLine} disabled={running} className="h-7 text-xs">
                <Plus className="w-3.5 h-3.5 mr-1" />
                Add Line
              </Button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="border-b border-border text-left text-[11px] text-muted-foreground">
                    <th className="py-1.5 pr-2">#</th>
                    <th className="py-1.5 pr-2">Warehouse *</th>
                    <th className="py-1.5 pr-2">Part Code *</th>
                    <th className="py-1.5 pr-2">Status *</th>
                    <th className="py-1.5 pr-2">UOM 1 *</th>
                    <th className="py-1.5 pr-2">Qty 1 *</th>
                    <th className="py-1.5 pr-2">Lot Number</th>
                    <th className="py-1.5 pr-2">Bin</th>
                    {direction === 'INCREASE' && <th className="py-1.5 pr-2">Unit Cost</th>}
                    <th className="py-1.5 w-8"></th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((line, idx) => (
                    <tr key={idx} className="border-b border-border/50">
                      <td className="py-1.5 pr-2 font-mono text-muted-foreground">{idx + 1}</td>
                      <td className="py-1.5 pr-2">
                        <Input
                          value={line.warehouse}
                          onChange={(e) => updateLine(idx, { warehouse: e.target.value })}
                          placeholder="W1"
                          disabled={running}
                          className="h-7 text-xs font-mono w-20"
                        />
                      </td>
                      <td className="py-1.5 pr-2">
                        <Input
                          value={line.partCode}
                          onChange={(e) => updateLine(idx, { partCode: e.target.value })}
                          placeholder="PART"
                          disabled={running}
                          className="h-7 text-xs font-mono w-32"
                        />
                      </td>
                      <td className="py-1.5 pr-2">
                        <Input
                          value={line.icStatusCode}
                          onChange={(e) => updateLine(idx, { icStatusCode: e.target.value.toUpperCase() })}
                          placeholder="QOH"
                          disabled={running}
                          className="h-7 text-xs font-mono w-20"
                        />
                      </td>
                      <td className="py-1.5 pr-2">
                        <Input
                          value={line.uom1}
                          onChange={(e) => updateLine(idx, { uom1: e.target.value.toUpperCase() })}
                          placeholder="EA"
                          disabled={running}
                          className="h-7 text-xs font-mono w-16"
                        />
                      </td>
                      <td className="py-1.5 pr-2">
                        <Input
                          value={line.quantity1}
                          onChange={(e) => updateLine(idx, { quantity1: e.target.value })}
                          placeholder="1"
                          disabled={running}
                          className="h-7 text-xs font-mono w-20"
                        />
                      </td>
                      <td className="py-1.5 pr-2">
                        <Input
                          value={line.icLotNumber}
                          onChange={(e) => updateLine(idx, { icLotNumber: e.target.value })}
                          placeholder={direction === 'INCREASE' ? 'Blank -> # (auto)' : 'Optional'}
                          disabled={running}
                          className="h-7 text-xs font-mono w-32"
                        />
                      </td>
                      <td className="py-1.5 pr-2">
                        <Input
                          value={line.binLocation}
                          onChange={(e) => updateLine(idx, { binLocation: e.target.value })}
                          placeholder="Optional"
                          disabled={running}
                          className="h-7 text-xs font-mono w-24"
                        />
                      </td>
                      {direction === 'INCREASE' && (
                        <td className="py-1.5 pr-2">
                          <Input
                            value={line.unitCost}
                            onChange={(e) => updateLine(idx, { unitCost: e.target.value })}
                            placeholder="0.00"
                            disabled={running}
                            className="h-7 text-xs font-mono w-20"
                          />
                        </td>
                      )}
                      <td className="py-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => removeLine(idx)}
                          disabled={running || lines.length <= 1}
                          className="h-7 w-7 p-0 text-muted-foreground hover:text-rose-500"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Live Confirmation */}
          {confirmExecute && (
            <div className="p-3 rounded-lg bg-amber-500/10 border border-amber-500/30 flex items-center justify-between gap-3">
              <div className="flex items-start gap-2 text-amber-800 dark:text-amber-300">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold">Confirm live inventory {direction.toLowerCase()}</p>
                  <p className="text-[11px]">
                    This will call <span className="font-mono">{direction === 'INCREASE' ? 'RS_INCR_INVENTORY_V2' : 'RS_DECR_INVENTORY_V2'}</span>{' '}
                    with movement <span className="font-mono">{control.movementCode}</span> for {lines.length} line(s) and update Ross inventory.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <Button size="sm" variant="ghost" onClick={() => setConfirmExecute(false)} className="text-xs h-7">
                  Cancel
                </Button>
                <Button size="sm" onClick={handleExecute} className="text-xs h-7">
                  Confirm Execute
                </Button>
              </div>
            </div>
          )}

          {/* Results */}
          {result && outcomeStyle && (
            <div className="space-y-3">
              <div className={`p-3 rounded-lg border flex items-start justify-between gap-3 ${outcomeStyle.cls}`}>
                <div className="flex items-start gap-2">
                  {outcomeStyle.icon}
                  <div>
                    <p className="font-semibold">{outcomeStyle.label}</p>
                    <p className="text-[11px] mt-0.5">{result.message}</p>
                  </div>
                </div>
                <span className="text-[11px] font-mono shrink-0">{(result.durationMs / 1000).toFixed(2)}s</span>
              </div>

              {result.messages.length > 0 && (
                <div className="border border-border rounded-lg overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowMessages((v) => !v)}
                    className="w-full px-3 py-2 bg-secondary/40 flex items-center justify-between text-xs font-medium"
                  >
                    <span>RS_SYS_MESSAGES ({result.messages.length})</span>
                    {showMessages ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                  </button>
                  {showMessages && (
                    <div className="max-h-48 overflow-y-auto divide-y divide-border/50">
                      {result.messages.map((m, i) => (
                        <div key={i} className="px-3 py-1.5 flex items-start gap-3 text-[11px]">
                          <span className="font-mono text-muted-foreground w-16 shrink-0">{m.number || '-'}</span>
                          <span className="font-mono text-muted-foreground w-10 shrink-0">Sev {m.severity}</span>
                          <span className="text-foreground">{m.text}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {(result.rawRequest || result.rawResponse) && (
                <div className="border border-border rounded-lg overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowRaw((v) => !v)}
                    className="w-full px-3 py-2 bg-secondary/40 flex items-center justify-between text-xs font-medium"
                  >
                    <span>Raw SOAP Request / Response</span>
                    {showRaw ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                  </button>
                  {showRaw && (
                    <div className="p-3 space-y-2 bg-background">
                      <div>
                        <p className="text-[10px] font-semibold text-muted-foreground mb-1">REQUEST</p>
                        <pre className="text-[10px] font-mono whitespace-pre-wrap break-all max-h-40 overflow-y-auto p-2 rounded bg-secondary/40">
                          {result.rawRequest}
                        </pre>
                      </div>
                      <div>
                        <p className="text-[10px] font-semibold text-muted-foreground mb-1">RESPONSE</p>
                        <pre className="text-[10px] font-mono whitespace-pre-wrap break-all max-h-40 overflow-y-auto p-2 rounded bg-secondary/40">
                          {result.rawResponse}
                        </pre>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        <DialogFooter className="pt-2 border-t border-border flex items-center justify-between">
          <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)} disabled={running}>
            Close
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => setConfirmExecute(true)}
            disabled={!canSubmit || confirmExecute}
          >
            {running ? (
              <>
                <RefreshCw className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                Executing...
              </>
            ) : (
              <>
                <Play className="w-3.5 h-3.5 mr-1.5" />
                Execute {direction === 'INCREASE' ? 'Increase V2' : 'Decrease V2'}
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
