import { useCallback, useEffect, useRef, useState } from 'react';
import { codexAccountBridge, type CodexAccountBridge, type CodexAccountState } from './codex-account';

export function useCodexAccount() {
  const [state, setState] = useState<CodexAccountState | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const requestRef = useRef(0);
  const available = Boolean(codexAccountBridge());

  useEffect(() => {
    const bridge = codexAccountBridge();
    if (!bridge) return;
    let active = true;
    let changed = false;
    const unsubscribe = bridge.onCodexAccountState(next => {
      changed = true;
      if (active) { setState(next); setError(''); }
    });
    void bridge.getCodexAccountState().then(next => {
      if (active && !changed) setState(next);
    }).catch(() => { if (active) setError('无法读取 Codex 登录状态，请重新检测。'); });
    return () => { active = false; requestRef.current += 1; unsubscribe(); };
  }, []);

  const run = useCallback(async (action: 'checkCodexAccount' | 'loginCodex' | 'cancelCodexLogin' | 'reopenCodexLogin') => {
    const bridge: CodexAccountBridge | undefined = codexAccountBridge();
    if (!bridge) return;
    const perform = bridge[action];
    if (!perform) return;
    const request = ++requestRef.current;
    setPending(true); setError('');
    try { const next = await perform(); if (request === requestRef.current) setState(next); }
    catch { if (request === requestRef.current) setError('Codex 登录操作未完成，请重试。'); }
    finally { if (request === requestRef.current) setPending(false); }
  }, []);

  return { state, available, pending, error, login: () => run('loginCodex'), recheck: () => run('checkCodexAccount'), cancel: () => run('cancelCodexLogin'), reopen: () => run('reopenCodexLogin') };
}
