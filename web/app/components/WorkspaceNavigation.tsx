import { useCallback, useEffect, useState } from 'react';
import { ArrowRightLeft, AudioLines, ChevronRight, Clapperboard, FolderOpen, Layers3, Scissors, Search, Sparkles } from 'lucide-react';
import type { ScoringMode } from '@/lib/narrative-arrangement';

export const WORKSPACE_PAGES = {
  'sound-effects': { label: '视频音效', title: '让画面里的声音发生', description: '从公盘或本机音效库挑选声音，按画面事件分层编排、同步试听与导出。', icon: AudioLines },
  score: { label: '影视配乐', title: '影视配乐工作台', description: '上传视频，自动推荐风格，一键生成连贯的纯音乐。', icon: Clapperboard },
  region: { label: '局部调整', title: '模型生成 · 局部调整', description: '选取已生成音乐的时间范围，填写修改意见；原版本保留，可随时切回。', icon: Scissors },
  versions: { label: '版本与试听', title: '找到最合适的那一版', description: '集中试听生成版和剪辑版，切换采用、调节音量、下载或删除。', icon: Layers3 },
  adapt: { label: '视频改版配乐', title: '视频改了，沿用原来的音乐', description: '上传新版视频，保留满意的 BGM 主题，适配新增镜头和长度变化。', icon: ArrowRightLeft },
  library: { label: '网上找 BGM 并剪辑', title: '找到音乐，再剪进画面', description: '根据画面风格和情绪寻找纯音乐，按片长与起伏剪辑，保留旋律连贯和完整收尾。', icon: Search },
  'library-adapt': { label: '已有 BGM 适配', title: '用已有 BGM 配当前画面', description: '保留上传原曲，按画面安排段落，在需要的范围补写与衔接。', icon: ArrowRightLeft },
} as const;
export type WorkspacePage = keyof typeof WORKSPACE_PAGES;

function currentPage(): WorkspacePage {
  const route = window.location.hash.replace(/^#\//, '');
  return Object.prototype.hasOwnProperty.call(WORKSPACE_PAGES, route) ? route as WorkspacePage : 'score';
}

export function useWorkspacePage() {
  const [page, setPage] = useState<WorkspacePage>(currentPage);
  useEffect(() => {
    const sync = () => setPage(currentPage());
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);
  const navigate = useCallback((next: WorkspacePage) => {
    if (window.location.hash !== `#/${next}`) window.location.hash = `/${next}`;
    setPage(next);
  }, []);
  return { page, navigate };
}

export default function WorkspaceNavigation({ page, onNavigate, versionCount, scoringMode, onScoringNavigate, locked, regionAvailable, projectCount, onOpenProjects }: {
  page: WorkspacePage; onNavigate: (page: WorkspacePage) => void; versionCount: number;
  scoringMode: ScoringMode; onScoringNavigate: (mode: ScoringMode, path: 'score' | 'library') => void; locked: boolean;
  regionAvailable: boolean; projectCount: number; onOpenProjects: () => void;
}) {
  const creationPage=page==='region'?'score':page==='library-adapt'?'library':page;
  return <nav className="workspace-navigation" aria-label="配乐功能">
    <div className="workspace-nav-section"><span className="workspace-nav-section-label">音效制作</span><button type="button" aria-label="视频音效" title="视频音效" className={'side-link'+(page==='sound-effects'?' selected':'')} aria-current={page==='sound-effects'?'page':undefined} onClick={()=>onNavigate('sound-effects')}><AudioLines size={17}/><span className="workspace-nav-label">视频音效</span></button></div>
    {(['standard','narrative'] as const).map(mode => <div className="workspace-scoring-group" key={mode}>
      <button type="button" className={'side-link workspace-mode-link'+(scoringMode===mode&&(creationPage==='score'||creationPage==='library')?' selected':'')} disabled={locked}
        aria-pressed={scoringMode===mode} onClick={()=>onScoringNavigate(mode,creationPage==='library'?'library':'score')}>
        {mode==='standard'?<Clapperboard size={17}/>:<Layers3 size={17}/>}<span className="workspace-nav-label">{mode==='standard'?'标准配乐':'复杂叙事'}</span>
      </button>
      <div className="workspace-scoring-paths">
        {(['score','library'] as const).map(path=><div key={path} className="workspace-creation-path"><button type="button" className={'side-link'+(scoringMode===mode&&creationPage===path?' selected':'')}
          aria-label={`${mode==='standard'?'标准配乐':'复杂叙事'} · ${path==='score'?'模型生成':'网上找 BGM 并剪辑'}`} aria-current={scoringMode===mode&&creationPage===path&&page!=='region'?'page':undefined}
          title={path==='score'?'模型生成':'网上找 BGM 并剪辑'} disabled={locked} onClick={()=>onScoringNavigate(mode,path)}>
          {path==='score'?<Sparkles size={14}/>:<Search size={14}/>}<span className="workspace-nav-label">{path==='score'?'模型生成':'网上找 BGM 并剪辑'}</span>
        </button>
        {path==='score'&&scoringMode===mode&&<button type="button" className={'side-link workspace-region-link'+(page==='region'?' selected':'')}
          aria-label={`${mode==='standard'?'标准配乐':'复杂叙事'} · 模型生成 · 局部调整`} aria-current={page==='region'?'page':undefined}
          title={regionAvailable?'局部调整已生成的音乐':'采用模型生成的 BGM 后，可进行局部调整'} disabled={!regionAvailable} onClick={()=>onNavigate('region')}>
          <Scissors size={12}/><span className="workspace-nav-label">局部调整</span>
        </button>}
        </div>)}
      </div>
    </div>)}
    <div className="workspace-nav-section"><span className="workspace-nav-section-label">成品与项目</span>
    {(['versions'] as WorkspacePage[]).map(id => {
      const { label, icon: Icon } = WORKSPACE_PAGES[id];
      return <button key={id} type="button" title={label} aria-label={label}
        aria-current={page === id ? 'page' : undefined} className={'side-link'+(page === id ? ' selected' : '')}
        onClick={() => onNavigate(id)}>
        <Icon size={17}/><span className="workspace-nav-label">{label}</span>
        {id === 'versions' && versionCount > 0 ? <span className="counter">{versionCount}</span> : page === id && <ChevronRight size={13}/>}
      </button>;
    })}
      <button type="button" aria-label="项目库" title="项目库" className="side-link" onClick={onOpenProjects}><FolderOpen size={17}/><span className="workspace-nav-label">项目库</span><span className="counter">{projectCount}</span></button>
    </div>
    <div className="workspace-nav-section"><span className="workspace-nav-section-label">沿用已有成果</span>
      <button type="button" aria-label="视频改版配乐" title="视频改版配乐" aria-current={page==='adapt'?'page':undefined}
        className={'side-link'+(page==='adapt'?' selected':'')} onClick={()=>onNavigate('adapt')}><ArrowRightLeft size={17}/><span className="workspace-nav-label">视频改版配乐</span></button>
    </div>
  </nav>;
}
