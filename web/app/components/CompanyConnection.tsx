import { useEffect, useRef, useState } from 'react';
import { Check, Info, LoaderCircle, RefreshCw, Wifi, X } from 'lucide-react';
import { companyConnectionLabel, companyServiceLabel, type CompanyConnectionState } from '@/lib/company-connection';
import '../company-connection.css';

type Props = { state: CompanyConnectionState | null; available: boolean; checking: boolean; error: string; onRecheck: () => void };

export default function CompanyConnection({ state, available, checking, error, onRecheck }: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const label = available ? error && !state ? '待恢复连接' : companyConnectionLabel(state) : '模型服务未检测';
  const connected = state?.status === 'connected';

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => { if (!rootRef.current?.contains(event.target as Node)) setOpen(false); };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { setOpen(false); triggerRef.current?.focus(); } };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onPointer); document.removeEventListener('keydown', onKey); };
  }, [open]);

  return <div className="company-connection" ref={rootRef}>
    <button ref={triggerRef} className={`connection-button company-connection-trigger${connected ? ' is-connected' : ''}`} aria-label={label} aria-expanded={open} aria-controls="company-connection-panel" onClick={() => setOpen(value => !value)}>
      {checking ? <LoaderCircle className="spin" size={14} /> : <Wifi size={14} />}<span role="status" aria-live="polite">{label}</span>
    </button>
    {open && <section className="company-connection-panel" id="company-connection-panel" role="dialog" aria-label="服务连接">
      <div className="company-connection-heading"><strong>服务连接</strong><button aria-label="关闭连接面板" onClick={() => { setOpen(false); triggerRef.current?.focus(); }}><X size={15} /></button></div>
      {!available ? <p>浏览器预览未检测本机服务。请在桌面版配置自己的模型连接。</p> : <>
        <p>只检查已配置的服务；尚未配置时不会连接。配置方法见项目 README。</p>
        {(['yue', 'updates'] as const).map(key => {
          const service = state?.[key];
          return <div className="company-service" key={key}>
            <div><strong>{key === 'yue' ? 'YuE2 音乐生成' : '软件更新服务'}</strong><span className={service?.status === 'connected' ? 'is-connected' : ''}>{service?.status === 'connected' ? <Check size={12} /> : service?.status === 'checking' || !service ? <LoaderCircle size={12} className="spin" /> : <Info size={12} />}{service ? companyServiceLabel(service) : '正在连接'}</span></div>
            {service?.status !== 'connected' && service?.message && <p>{service.message}</p>}
          </div>;
        })}
        {error && <p className="company-connection-error" role="alert">{error}</p>}
        <div className="company-connection-actions"><button className="button small secondary" disabled={checking} onClick={onRecheck}><RefreshCw className={checking ? 'spin' : ''} size={13} />{checking ? '正在检测…' : '重新检测'}</button></div>
      </>}
    </section>}
  </div>;
}
