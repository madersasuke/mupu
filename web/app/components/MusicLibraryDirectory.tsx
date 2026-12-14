import { useState } from 'react';
import { Check, Copy, ExternalLink, Globe2, Search, Upload } from 'lucide-react';
import { LIBRARY_WEBSITES, libraryWebsiteKeywords, libraryWebsiteUrl } from '@/lib/music-library-sites';

export default function MusicLibraryDirectory({ query, disabled, canUpload, uploadReason, onUpload }: {
  query: string; disabled: boolean; canUpload: boolean; uploadReason?: string; onUpload: () => void;
}) {
  const [region, setRegion] = useState('all'), [copied, setCopied] = useState(false);
  const keywords = libraryWebsiteKeywords(query);
  const sites = LIBRARY_WEBSITES.filter(site => region === 'all' || site.region === region);
  async function copy() {
    try { await navigator.clipboard.writeText(keywords); setCopied(true); }
    catch { setCopied(false); document.querySelector<HTMLInputElement>('#library-website-keywords')?.select(); }
  }
  return <section className="library-directory" aria-label="更多配乐网站">
    <div className="library-directory-intro panel">
      <div><span className="eyebrow">MORE MUSIC LIBRARIES</span><h2>把整个配乐工作流接起来</h2><p>去更多曲库挑选音乐，在官网登录或取得授权后下载完整音频，再导入幕谱，沿用当前画面分析自动剪辑。</p></div>
      <button className="button primary" disabled={disabled || !canUpload} onClick={onUpload} title={uploadReason || '导入已下载的完整音乐'}><Upload size={16}/>导入下载的 BGM</button>
    </div>
    <div className="library-website-query"><Search size={17}/><label htmlFor="library-website-keywords">当前曲风关键词</label><input id="library-website-keywords" value={keywords} readOnly onFocus={e => e.target.select()}/><button type="button" onClick={() => void copy()}>{copied ? <Check size={14}/> : <Copy size={14}/>} {copied ? '已复制' : '复制关键词'}</button></div>
    <div className="library-directory-filters" role="group" aria-label="网站地区">{[['all', '全部网站'], ['cn', '国内 / 罐头音乐'], ['global', '国际曲库'], ['jp', '日式 / 和风']].map(([id, label]) => <button type="button" key={id} aria-pressed={region === id} onClick={() => setRegion(id)}>{label}</button>)}<span>{sites.length} 个官方入口</span></div>
    <div className="library-website-grid">{sites.map(site => <article className="panel library-website-card" key={site.id}>
      <div><span className="library-website-icon"><Globe2 size={19}/></span><span className="library-website-access">{site.access}</span></div>
      <h3>{site.name}</h3><p>{site.description}</p>
      <a className="button secondary" href={libraryWebsiteUrl(site, query)} target="_blank" rel="noreferrer">{site.search ? '按当前风格搜索' : '打开官网曲库'}<ExternalLink size={13}/></a>
    </article>)}</div>
    <p className="library-directory-note">这些入口在官网完成选曲与下载，不计入幕谱的自动曲库。试听预览片段不会自动当作成品导入；完整音频导入后，原曲与剪辑版本都会保留。</p>
  </section>;
}
