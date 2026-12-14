import { useEffect, useRef, useState } from 'react';
import { Link2, LoaderCircle, Music2, Upload, X } from 'lucide-react';
import { analyzeReferenceBlob, canStartReferenceLink, MAX_REFERENCE_BYTES, type MusicReferenceLinkIntent, type MusicReferenceProfile } from '@/lib/music-reference';
import '../music-reference.css';

type MusicReferenceProps = {
  profile?: MusicReferenceProfile;
  disabled?: boolean;
  ownerKey: string;
  onApply: (profile: MusicReferenceProfile, blob: Blob) => void | Promise<void>;
  onRemove: () => void;
  onBusyChange?: (busy: boolean) => void;
};

const brightnessLabels = { warm: '温暖偏暗', balanced: '明暗均衡', bright: '清亮偏明' };
const densityLabels = { sparse: '疏朗', moderate: '适中', dense: '密集' };

async function responseAudio(response: Response, signal: AbortSignal) {
  if (!response.ok) {
    // The API returns safe errors. Do not display arbitrary upstream HTML or response bodies.
    let message = '暂时无法读取该链接，请上传本地音频文件。';
    try {
      const result: unknown = await response.json();
      if (result && typeof result === 'object' && 'error' in result && typeof result.error === 'string') message = result.error.slice(0, 180);
    } catch { /* A non-JSON error is not user-facing text. */ }
    throw new Error(message);
  }
  if (!/^audio\//i.test(response.headers.get('Content-Type') || '')) throw new Error('这个链接没有返回可读取的音频，请上传本地音频文件。');
  const contentLength = Number(response.headers.get('Content-Length'));
  if (Number.isFinite(contentLength) && contentLength > MAX_REFERENCE_BYTES) throw new Error('参考音频超过 25 MB，请上传较短的片段。');
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  if (!response.body) throw new Error('链接未返回音频，请上传本地音频文件。');
  const reader = response.body.getReader();
  try {
    while (true) {
      if (signal.aborted) throw new DOMException('已取消', 'AbortError');
      const item = await reader.read();
      if (item.done) break;
      size += item.value.byteLength;
      if (size > MAX_REFERENCE_BYTES) throw new Error('参考音频超过 25 MB，请上传较短的片段。');
      const copy = new Uint8Array(item.value.byteLength); copy.set(item.value); chunks.push(copy);
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  if (!size) throw new Error('参考音频为空，请换一个链接或上传文件。');
  return new Blob(chunks, { type: response.headers.get('Content-Type') || 'audio/mpeg' });
}

export default function MusicReference({ profile, disabled = false, ownerKey, onApply, onRemove, onBusyChange }: MusicReferenceProps) {
  const input = useRef<HTMLInputElement>(null);
  const serial = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const currentOwner = useRef(ownerKey);
  const callbacks = useRef({ onApply, onRemove, onBusyChange });
  const linkIntent = useRef<MusicReferenceLinkIntent | undefined>(undefined);
  const pending = useRef({ owner: ownerKey, value: false });
  const objectUrl = useRef<string | null>(null);
  const [link, setLink] = useState('');
  const [linkOpen, setLinkOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [previewUrl, setPreviewUrl] = useState<string>();
  const [previewProfileId, setPreviewProfileId] = useState<string>();
  // Render-time ownership makes even a result settling before effect cleanup stale immediately.
  currentOwner.current = ownerKey;
  callbacks.current = { onApply, onRemove, onBusyChange };

  function notifyBusy(value: boolean, owner = currentOwner.current, updateState = true) {
    if (currentOwner.current !== owner) return;
    if (updateState) setBusy(value);
    if (pending.current.owner === owner && pending.current.value === value) return;
    pending.current = { owner, value };
    callbacks.current.onBusyChange?.(value);
  }

  function invalidate() {
    serial.current++;
    controller.current?.abort(); controller.current = null;
  }
  function revokePreview() {
    if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    objectUrl.current = null;
    setPreviewUrl(undefined); setPreviewProfileId(undefined);
  }
  function cancel() {
    if (linkIntent.current?.ownerKey === currentOwner.current) linkIntent.current.status = 'cancelled';
    invalidate(); notifyBusy(false);
  }

  useEffect(() => {
    invalidate(); linkIntent.current = undefined;
    revokePreview(); setLink(''); setError(''); notifyBusy(false, ownerKey);
    return () => {
      invalidate();
      if (linkIntent.current?.ownerKey === ownerKey) linkIntent.current.status = 'cancelled';
      // The old owner's cleanup must not clear a new owner's pending operation.
      notifyBusy(false, ownerKey, false);
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
      objectUrl.current = null;
    };
    // Each owner has isolated requests, preview URLs and timers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownerKey]);

  useEffect(() => { if (disabled) cancel(); }, [disabled]);

  async function analyze(blob: Blob, name: string, source: 'file' | 'link', operation: { token: number; owner: string; signal: AbortSignal }) {
    const active = () => !operation.signal.aborted && operation.token === serial.current && currentOwner.current === operation.owner;
    const result = await analyzeReferenceBlob(blob, { name, source, signal: operation.signal });
    if (!active()) return;
    // Only a decoded, measured profile is applied. A saved URL alone never constrains generation.
    await callbacks.current.onApply(result, blob);
    if (!active()) return;
    revokePreview();
    const nextUrl = URL.createObjectURL(blob); objectUrl.current = nextUrl;
    setPreviewUrl(nextUrl); setPreviewProfileId(result.id); setError('');
  }

  async function run(source: 'file' | 'link', file?: File, url?: string) {
    invalidate();
    const token = serial.current, owner = currentOwner.current;
    const abort = new AbortController(); controller.current = abort;
    const active = () => token === serial.current && currentOwner.current === owner && !abort.signal.aborted;
    notifyBusy(true, owner); setError('');
    try {
      if (file) await analyze(file, file.name, source, { token, owner, signal: abort.signal });
      else {
        const response = await fetch('/api/music/reference', {
          method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url }), signal: abort.signal,
        });
        const blob = await responseAudio(response, abort.signal);
        if (!active()) return;
        let name = '链接参考音乐';
        const encodedName = response.headers.get('X-Reference-Name');
        if (encodedName) { try { name = decodeURIComponent(encodedName); } catch { /* Keep safe default. */ } }
        await analyze(blob, name, source, { token, owner, signal: abort.signal });
      }
    } catch (caught) {
      if (active()) setError(caught instanceof Error ? caught.message : '参考音乐读取失败，请上传本地音频文件。');
    } finally {
      if (active()) { notifyBusy(false, owner); controller.current = null; }
    }
  }

  useEffect(() => {
    const value = link.trim();
    const intent = linkIntent.current;
    if (!canStartReferenceLink(intent, ownerKey, value, disabled)) return;
    notifyBusy(true, ownerKey);
    const timer = setTimeout(() => {
      if (linkIntent.current !== intent || !canStartReferenceLink(intent, currentOwner.current, value, disabled)) return;
      intent!.status = 'started';
      void run('link', undefined, value);
    }, 650);
    return () => clearTimeout(timer);
    // Deliberately not tied to parent callback identity: those live in callbacks.current.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link, ownerKey, disabled]);

  function changeLink(value: string) {
    cancel(); setError('');
    const nextValue = value.slice(0, 2000);
    linkIntent.current = { ownerKey: currentOwner.current, url: nextValue.trim(), status: 'waiting' };
    setLink(nextValue);
    // Cover the debounce window too: generation cannot freeze before the reference is applied.
    if (canStartReferenceLink(linkIntent.current, currentOwner.current, nextValue, disabled)) notifyBusy(true);
  }
  function validateLink() {
    if (!link.trim()) return;
    try {
      const parsed = new URL(link.trim());
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error();
    } catch { setError('请粘贴完整的音乐参考链接，或直接上传音频文件。'); }
  }
  function remove() { cancel(); setLink(''); setError(''); revokePreview(); callbacks.current.onRemove(); }

  return <section className="music-reference" aria-labelledby="music-reference-heading">
    <div className="music-reference-heading">
      <h3 id="music-reference-heading"><Music2 size={16} />参考音乐（可选）</h3>
      {profile && <button type="button" className="music-reference-remove" onClick={remove} disabled={disabled} aria-label="移除参考音乐"><X size={14} />移除</button>}
    </div>
    <p>提取节奏、音色明暗和动态作为风格参考，不照搬旋律。</p>
    <div className="music-reference-inputs">
      <input ref={input} type="file" accept="audio/*,.mp3,.wav,.m4a,.flac,.ogg,.aac,.aiff,.aif" hidden onChange={event => {
        const file = event.target.files?.[0]; event.target.value = '';
        if (file && !disabled) { cancel(); setLink(''); void run('file', file); }
      }} />
      <button type="button" className="button small secondary" disabled={disabled} onClick={() => input.current?.click()}><Upload size={14} />上传音频</button>
      <button type="button" className="button small secondary" disabled={disabled} aria-expanded={linkOpen} onClick={() => setLinkOpen(value => !value)}><Link2 size={14} />参考链接</button>
    </div>
    {linkOpen && <label className="music-reference-link"><span>粘贴后自动读取</span><input type="url" inputMode="url" value={link} maxLength={2000} onChange={event => changeLink(event.target.value)} onBlur={validateLink} placeholder="https://…" aria-label="音乐参考链接" disabled={disabled} autoComplete="off" /></label>}
    {busy && <div className="music-reference-status" role="status"><LoaderCircle size={14} className="spin" /><span>正在读取参考并调整风格…</span><button type="button" onClick={cancel}>取消</button></div>}
    {error && <p className="music-reference-error" role="alert">{error}{!error.includes('上传') && ' 可改为上传本地音频文件。'}</p>}
    {profile && <div className="music-reference-applied">
      <strong>{profile.name}</strong><span className="music-reference-applied-label">已应用声音特征</span>
      <p>{brightnessLabels[profile.brightness]} · 节奏{densityLabels[profile.rhythmicDensity]}{profile.tempoBpm !== null && profile.tempoConfidence >= 0.35 ? ` · 约 ${profile.tempoBpm} BPM` : ''}</p>
      {previewUrl && previewProfileId === profile.id && <audio controls preload="metadata" src={previewUrl} aria-label="试听参考音乐" />}
    </div>}
    {!profile && !busy && <small>25 MB 以内，最长 5 分钟；自动参考前 90 秒。</small>}
  </section>;
}
