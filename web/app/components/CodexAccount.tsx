import { useEffect, useRef, useState } from 'react';
import { Check, ExternalLink, LoaderCircle, RefreshCw, UserRound, X } from 'lucide-react';
import { useCodexAccount } from '@/lib/use-codex-account';
import '../codex-account.css';

export default function CodexAccount() {
  const { state, available, pending, error, login, recheck, cancel, reopen } = useCodexAccount();
  const [open, setOpen] = useState(false);
  const promptedRef = useRef(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const signingIn = state?.status === 'signing-in';
  const signedIn = state?.status === 'signed-in';
  const checking = available && (!state || state.status === 'checking');

  useEffect(() => {
    if (state?.status === 'signed-out' && state.needsLogin && !promptedRef.current) {
      promptedRef.current = true;
      setOpen(true);
    }
    if (state?.status === 'signed-in') setOpen(false);
  }, [state]);

  useEffect(() => {
    if (open) panelRef.current?.focus();
  }, [open]);

  async function dismiss() {
    promptedRef.current = true;
    if (signingIn) await cancel();
    setOpen(false);
    triggerRef.current?.focus();
  }

  const label = signedIn ? 'Codex 已连接' : signingIn ? '正在登录 Codex' : checking ? '正在检测 Codex' : '登录 Codex';
  return <>
    <button ref={triggerRef} className={`connection-button codex-account-trigger${signedIn ? ' is-connected' : ''}`} aria-label={label} aria-haspopup="dialog" aria-expanded={open} onClick={() => { promptedRef.current = true; setOpen(true); }}>
      {signingIn || checking ? <LoaderCircle className="spin" size={14} /> : signedIn ? <Check size={14} /> : <UserRound size={14} />}<span>{label}</span>
    </button>
    {open && <div className="modal-backdrop codex-account-backdrop" onClick={event => { if (event.target === event.currentTarget) void dismiss(); }}>
      <div ref={panelRef} className="modal codex-account-modal" role="dialog" aria-modal="true" aria-labelledby="codex-account-title" tabIndex={-1} onKeyDown={event => {
        if (event.key === 'Escape') { event.stopPropagation(); void dismiss(); }
        if (event.key === 'Tab') {
          const controls = panelRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
          if (!controls?.length) return;
          if (event.shiftKey && (document.activeElement === controls[0] || document.activeElement === panelRef.current)) { event.preventDefault(); controls[controls.length - 1].focus(); }
          else if (!event.shiftKey && document.activeElement === controls[controls.length - 1]) { event.preventDefault(); controls[0].focus(); }
        }
      }}>
        <div className="modal-heading"><h2 id="codex-account-title">{signedIn ? 'Codex 已连接' : '登录你的 Codex'}</h2><button aria-label="关闭 Codex 登录" onClick={() => void dismiss()}><X size={18} /></button></div>
        {!available ? <p className="modal-intro">请在桌面版中连接 Codex。浏览器预览不会读取你的登录状态。</p> : <>
          <p className="modal-intro">使用你自己的 Codex 账号，在浏览器完成官方登录。登录成功后自动启用画面理解，为视频推荐音乐风格。</p>
          <div className={`codex-account-status${signedIn ? ' is-connected' : ''}`} role="status" aria-live="polite">{checking || signingIn ? <LoaderCircle className="spin" size={17} /> : signedIn ? <Check size={17} /> : <UserRound size={17} />}<span>{state?.message || '正在读取 Codex 登录状态…'}</span></div>
          {signingIn && <p className="codex-account-hint">请在打开的浏览器中完成登录授权，然后回到幕谱。</p>}
          {error && <p className="codex-account-error" role="alert">{error}</p>}
          <div className="codex-account-actions">
            {signedIn ? <button className="button primary" onClick={() => void dismiss()}>完成</button>
              : signingIn ? <><button className="button secondary" onClick={() => void dismiss()}>取消登录</button>{state?.canReopenLogin && <button className="button primary" onClick={() => void reopen()}><ExternalLink size={14} />重新打开授权网页</button>}</>
                : <>
                  <button className="button secondary" disabled={pending} onClick={() => void dismiss()}>暂时跳过</button>
                  {(state?.status === 'error' || state?.status === 'unavailable' || error) && <button className="button secondary" disabled={pending} onClick={() => void recheck()}><RefreshCw size={14} />重新检测</button>}
                  <button className="button primary" disabled={pending || checking || state?.status === 'unavailable'} onClick={() => void login()}>{pending ? <LoaderCircle className="spin" size={14} /> : <ExternalLink size={14} />}登录 Codex</button>
                </>}
          </div>
          {!signedIn && <p className="codex-account-hint">暂时跳过后，仍可根据画面运动、色彩和剪辑节奏自动配乐。稍后可从右上角登录。</p>}
        </>}
      </div>
    </div>}
  </>;
}
