import { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, Check, Info, LoaderCircle, RefreshCw, RotateCw, X } from 'lucide-react';
import { desktopUpdateBridge, type DesktopUpdateState } from '@/lib/desktop-updates';
import '../desktop-updates.css';

const phaseTitle: Record<DesktopUpdateState['phase'], string> = {
  unconfigured:'更新服务待配置',unsupported:'请使用安装版更新',idle:'随时检查新版本',checking:'正在检查更新',available:'有新版本可用',
  downloading:'正在下载更新',ready:'更新已准备好','up-to-date':'已是最新版本',error:'暂时无法完成更新',
};

export default function DesktopUpdates() {
  const [open,setOpen]=useState(false);
  const [state,setState]=useState<DesktopUpdateState|null>(null);
  const [error,setError]=useState('');
  const [pendingAction,setPendingAction]=useState<'checkForUpdates'|'downloadUpdate'|'installUpdate'|null>(null);
  const pendingRef=useRef(false);
  const stateVersionRef=useRef(0);
  const rootRef=useRef<HTMLDivElement>(null);
  const triggerRef=useRef<HTMLButtonElement>(null);
  const available=state?.phase==='available'||state?.phase==='ready';
  const checking=pendingAction==='checkForUpdates'||state?.phase==='checking';
  const working=!!pendingAction||checking||state?.phase==='downloading';

  useEffect(()=>{
    const bridge=desktopUpdateBridge();
    if(!bridge)return;
    let active=true;
    const initialVersion=stateVersionRef.current;
    const unsubscribe=bridge.onUpdateState(next=>{stateVersionRef.current++;if(active){setState(next);setError('');}});
    void bridge.getUpdateState().then(next=>{if(active&&stateVersionRef.current===initialVersion)setState(next);}).catch(()=>{if(active&&stateVersionRef.current===initialVersion)setError('无法读取更新状态，请重新检查。');});
    return()=>{active=false;unsubscribe();};
  },[]);

  useEffect(()=>{
    if(!open)return;
    const onPointer=(event:PointerEvent)=>{if(!rootRef.current?.contains(event.target as Node))setOpen(false);};
    const onKey=(event:KeyboardEvent)=>{if(event.key==='Escape'){setOpen(false);triggerRef.current?.focus();}};
    document.addEventListener('pointerdown',onPointer);
    document.addEventListener('keydown',onKey);
    return()=>{document.removeEventListener('pointerdown',onPointer);document.removeEventListener('keydown',onKey);};
  },[open]);

  async function run(action:'checkForUpdates'|'downloadUpdate'|'installUpdate') {
    const bridge=desktopUpdateBridge();
    if(!bridge||pendingRef.current||working)return;
    if(action==='checkForUpdates'&&(state?.configured===false||state?.supported===false))return;
    pendingRef.current=true;
    stateVersionRef.current++;
    setError('');setPendingAction(action);
    try {setState(await bridge[action]());}
    catch(e){
      const message=e instanceof Error?e.message:'更新操作未完成，请重试。';
      setError(message);
      setState(current=>current&&(current.phase==='checking'||current.phase==='downloading')?{...current,phase:'error',message}:current);
    }
    finally {pendingRef.current=false;setPendingAction(null);}
  }

  function openUpdates() {
    setOpen(true);
    if(!available)void run('checkForUpdates');
  }

  const bridge=desktopUpdateBridge();
  const progress=Math.min(100,Math.max(0,state?.progress??0));
  const buttonLabel=checking?'检查中…':state?.phase==='downloading'?'下载中…':state?.phase==='ready'?'重启安装':state?.phase==='available'?'发现更新':'检查更新';
  return <div className="desktop-updates" ref={rootRef}>
    <button ref={triggerRef} className={'connection-button update-trigger '+(available?'has-update':'')} aria-label={buttonLabel} aria-expanded={open} aria-controls="desktop-update-panel" onClick={openUpdates}>
      {working?<LoaderCircle className="spin" size={14}/>:<RefreshCw size={14}/>}<span>{buttonLabel}</span>{available&&<i aria-label="有可用更新"/>}
    </button>
    {open&&<section className="desktop-update-panel" id="desktop-update-panel" role="dialog" aria-label="软件更新">
      <div className="desktop-update-heading"><strong>幕谱更新</strong><button aria-label="关闭更新面板" onClick={()=>{setOpen(false);triggerRef.current?.focus();}}><X size={15}/></button></div>
      <div className="desktop-update-version">{state?.version?`当前版本 v${state.version}`:bridge?'正在读取版本…':'浏览器预览'}</div>
      <div className="desktop-update-status" role="status">{working?<LoaderCircle className="spin" size={17}/>:state?.phase==='up-to-date'?<Check size={17}/>:<Info size={17}/>}<strong>{!bridge?'请在桌面版中检查更新':checking?'正在检查更新':error?'暂时无法完成更新':state?phaseTitle[state.phase]:'正在读取更新状态'}</strong></div>
      {state?.availableVersion&&<p className="desktop-update-target">新版本 v{state.availableVersion}</p>}
      <p className="desktop-update-message">{!bridge?'安装桌面版后，可在这里下载新版本并重启安装。':checking?'正在连接更新服务，请稍候…':state?.message||(!state?.configured?'更新服务尚未配置，请按项目 README 设置自己的更新源。':'点击检查更新即可获取新版本。')}</p>
      {state?.phase==='downloading'&&<div className="desktop-update-progress"><progress max={100} value={progress} aria-label="更新下载进度"/><span>{Math.round(progress)}%</span></div>}
      {error&&<p className="desktop-update-error" role="alert">{error}</p>}
      {state?.phase==='ready'&&<p className="desktop-update-message">安装时软件会重启，请先保存当前工程。</p>}
      {bridge&&<div className="desktop-update-actions">
        {state?.phase==='ready'?<button className="button primary" disabled={working} onClick={()=>void run('installUpdate')}><RotateCw size={14}/>重启并安装</button>
          :state?.phase==='available'?<button className="button primary" disabled={working} onClick={()=>void run('downloadUpdate')}><ArrowDownToLine size={14}/>下载更新</button>
          :<button className="button secondary" disabled={working||state?.configured===false||state?.supported===false} onClick={()=>void run('checkForUpdates')}><RefreshCw size={14}/>{working?'请稍候…':'检查更新'}</button>}
      </div>}
    </section>}
  </div>;
}
