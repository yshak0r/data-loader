import React, { useEffect, useState } from 'react';
import { Globe, CheckCircle2, AlertTriangle, RefreshCw, Save, PlugZap, RotateCcw } from 'lucide-react';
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
import { RossConnectConfig } from '../../types/dcloader';
import {
  DEFAULT_ROSS_CONNECT_CONFIG,
  isRossConnectConfigured,
  rossConnectClient,
} from '../../lib/rossConnectClient';

interface RossConnectSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  config: RossConnectConfig;
  companyCode: string;
  onSave: (cfg: RossConnectConfig) => void;
}

type FieldKey = keyof RossConnectConfig;

const FIELDS: { key: FieldKey; label: string; hint: string; type?: string; wide?: boolean }[] = [
  { key: 'endpointUrl', label: 'Endpoint URL', hint: 'ConnectService.asmx address the SOAP request is posted to', wide: true },
  { key: 'soapAction', label: 'SOAPAction', hint: 'HTTP SOAPAction header', wide: true },
  { key: 'host', label: 'Ross Host', hint: 'ExecuteXML <host>' },
  { key: 'port', label: 'Ross Port', hint: 'ExecuteXML <port>' },
  { key: 'username', label: 'Username', hint: 'Connect service user' },
  { key: 'password', label: 'Password', hint: 'Stored locally on this machine', type: 'password' },
  { key: 'application', label: 'Application', hint: 'Ross application, e.g. dev_ft' },
  { key: 'database', label: 'Database', hint: 'Method <database>, usually DEFAULT' },
  { key: 'methodNamespace', label: 'Method Namespace', hint: 'xmlns of the <method> element', wide: true },
  { key: 'timeoutSeconds', label: 'Timeout (seconds)', hint: 'Live runs over many orders can take minutes', type: 'number' },
];

export const RossConnectSettingsDialog: React.FC<RossConnectSettingsDialogProps> = ({
  open,
  onOpenChange,
  config,
  companyCode,
  onSave,
}) => {
  const [draft, setDraft] = useState<RossConnectConfig>(config);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  useEffect(() => {
    if (open) {
      setDraft(config);
      setTestResult(null);
    }
  }, [open, config]);

  const update = (key: FieldKey, value: string) => {
    setDraft((prev) => ({
      ...prev,
      [key]: key === 'timeoutSeconds' ? Number(value) || 0 : value,
    }));
    setTestResult(null);
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    const res = await rossConnectClient.testConnection(draft, companyCode);
    setTesting(false);
    if (res.outcome === 'info') {
      setTestResult({ ok: true, message: `Ross Connect answered in ${res.durationMs} ms. RS_APPLY_PROMOTIONS is reachable.` });
    } else {
      setTestResult({ ok: false, message: res.message || 'Test failed.' });
    }
  };

  const handleSave = () => {
    onSave(draft);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !testing && onOpenChange(o)}>
      <DialogContent className="max-w-2xl bg-card border-border p-6 max-h-[90vh] flex flex-col overflow-hidden">
        <DialogHeader className="space-y-1">
          <div className="flex items-center gap-2">
            <div className="w-9 h-9 rounded-lg bg-sky-500/10 border border-sky-500/30 flex items-center justify-center text-sky-600 dark:text-sky-400">
              <Globe className="w-5 h-5" />
            </div>
            <div>
              <DialogTitle className="text-base font-bold text-foreground">Ross Connect (SOAP) Settings</DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground">
                Web service used by <span className="font-mono">Apply Promotions</span> (RS_APPLY_PROMOTIONS).
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="grid grid-cols-2 gap-3 my-2 overflow-y-auto pr-1">
          {FIELDS.map((f) => (
            <div key={f.key} className={f.wide ? 'col-span-2 space-y-1' : 'space-y-1'}>
              <Label className="text-xs font-medium">{f.label}</Label>
              <Input
                type={f.type ?? 'text'}
                value={String(draft[f.key] ?? '')}
                onChange={(e) => update(f.key, e.target.value)}
                className="h-8 text-xs font-mono"
                autoComplete="off"
              />
              <p className="text-[10px] text-muted-foreground">{f.hint}</p>
            </div>
          ))}
        </div>

        {testResult && (
          <div
            className={`p-3 rounded-lg border text-xs flex items-start gap-2 ${
              testResult.ok
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-800 dark:text-emerald-300'
                : 'bg-rose-500/10 border-rose-500/30 text-rose-800 dark:text-rose-300'
            }`}
          >
            {testResult.ok ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            )}
            <span className="leading-snug break-all">{testResult.message}</span>
          </div>
        )}

        <DialogFooter className="flex items-center justify-between gap-2 pt-2 border-t border-border">
          <Button
            variant="ghost"
            size="sm"
            className="text-xs mr-auto"
            onClick={() => setDraft({ ...DEFAULT_ROSS_CONNECT_CONFIG, password: '' })}
            disabled={testing}
          >
            <RotateCcw className="w-3.5 h-3.5 mr-1" /> Defaults
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="text-xs"
            onClick={handleTest}
            disabled={testing || !isRossConnectConfigured(draft) || !companyCode}
            title={!companyCode ? 'Set a company code on the SQL connection first' : undefined}
          >
            {testing ? (
              <RefreshCw className="w-3.5 h-3.5 mr-1 animate-spin" />
            ) : (
              <PlugZap className="w-3.5 h-3.5 mr-1" />
            )}
            Test Connection
          </Button>
          <Button size="sm" className="text-xs" onClick={handleSave} disabled={testing}>
            <Save className="w-3.5 h-3.5 mr-1" /> Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
