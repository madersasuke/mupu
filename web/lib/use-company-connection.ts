import { useCallback, useEffect, useState } from 'react';
import { companyConnectionBridge, type CompanyConnectionState } from './company-connection';

export function useCompanyConnection() {
  const [state, setState] = useState<CompanyConnectionState | null>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const available = Boolean(companyConnectionBridge());

  useEffect(() => {
    const bridge = companyConnectionBridge();
    if (!bridge) return;
    let active = true;
    let changed = false;
    const unsubscribe = bridge.onCompanyConnectionState(next => {
      changed = true;
      if (active) { setState(next); setError(''); }
    });
    void bridge.getCompanyConnectionState().then(next => {
      if (active && !changed) setState(next);
    }).catch(() => { if (active) setError('暂时无法读取连接状态，软件会自动重试。'); });
    return () => { active = false; unsubscribe(); };
  }, []);

  const recheck = useCallback(async () => {
    const bridge = companyConnectionBridge();
    if (!bridge) return;
    setPending(true); setError('');
    try { setState(await bridge.checkCompanyConnection()); }
    catch { setError('连接检测暂未完成，软件会自动重试。'); }
    finally { setPending(false); }
  }, []);

  return { state, available, checking: pending || state?.checking === true, error, recheck };
}
