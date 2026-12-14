'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createHash}=require('node:crypto');
const {Readable}=require('node:stream');
const {parseRange}=require('../../desktop/local-server.cjs');
const definitions=require('../../shared/sound-effects.json');
const AUDIO={'.wav':'audio/wav','.mp3':'audio/mpeg','.flac':'audio/flac','.ogg':'audio/ogg','.m4a':'audio/mp4','.aif':'audio/aiff','.aiff':'audio/aiff'};
const DEFAULT_ROOT='';
const sha=text=>createHash('sha256').update(text).digest('hex');
let directory=path.join(os.tmpdir(),'mupu-sound-library'),root=DEFAULT_ROOT,entries=[],index=new Map(),scanning=null,lastError='',chooseFolder;
const normalize=value=>String(value).replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase().replace(/[_\-.,/\\()[\]]/g,' ');
const match=(text,term)=>/[\u3400-\u9fff]/.test(term)?text.includes(term):new RegExp('(?:^|[^a-z])'+term.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?:$|[^a-z])','i').test(text);
function inside(base,file){const relative=path.relative(base,file);return !!relative&&!relative.startsWith('..')&&!path.isAbsolute(relative);}
function musicFile(relative){return relative.split(/[\\/]/).some(part=>/音乐库|music library|soundtrack/i.test(part)||/旅拍音乐$/i.test(part));}
function publicEntry(entry){const {relative,...rest}=entry;return {...rest,folder:path.dirname(relative).replaceAll('\\',' / '),url:'/api/sound-effects/assets/'+entry.id,listeningVerified:false};}
function loadEntries(values){entries=values;index=new Map(values.map(entry=>[entry.id,entry]));}
async function configureSoundEffects(options={}){
  directory=path.resolve(options.dataRoot||directory);chooseFolder=options.chooseFolder;
  await fs.promises.mkdir(directory,{recursive:true});
  root=options.root||DEFAULT_ROOT;loadEntries([]);
  if(root&&!path.isAbsolute(root))throw Error('请选择绝对路径的音效目录。');
  if(!options.root){try{const saved=JSON.parse(await fs.promises.readFile(path.join(directory,'library-settings.json'),'utf8'));if(typeof saved.root==='string'&&path.isAbsolute(saved.root))root=saved.root;}catch{}}
  try{const saved=JSON.parse(await fs.promises.readFile(path.join(directory,'library-index.json'),'utf8'));if(root&&saved.root===root&&Array.isArray(saved.entries)&&saved.entries.length<=100000){loadEntries(saved.entries.filter(entry=>entry&&/^[a-f0-9]{24}$/.test(entry.id)&&typeof entry.relative==='string'&&inside(root,path.resolve(root,entry.relative))&&AUDIO[path.extname(entry.relative).toLowerCase()]&&Number.isSafeInteger(entry.bytes)&&entry.bytes>0&&!musicFile(entry.relative)));}}catch{loadEntries([]);}
  // Never make application startup wait for SMB negotiation or a disconnected share.
  return {root,count:entries.length};
}
async function status(){if(!root)return {root:'',configured:false,available:false,scanning:false,count:0,lastError:'',folderPickerAvailable:typeof chooseFolder==='function'};let timer;const probe=fs.promises.stat(root).then(stat=>stat.isDirectory()).catch(()=>false);const available=await Promise.race([probe,new Promise(resolve=>{timer=setTimeout(()=>resolve(false),3000);})]);clearTimeout(timer);return {root,configured:true,available,scanning:!!scanning,count:entries.length,lastError,folderPickerAvailable:typeof chooseFolder==='function'};}
async function scan(){
  if(!root)throw Error('请先选择音效素材目录。');
  if(scanning)return scanning;
  scanning=(async()=>{
    const base=await fs.promises.realpath(root),found=[],pending=[];let excludedMusic=0;
    async function visit(folder){for(const item of await fs.promises.readdir(folder,{withFileTypes:true})){
      if(item.isSymbolicLink())continue;
      const file=path.join(folder,item.name),relative=path.relative(base,file);
      if(item.isDirectory()){if(musicFile(relative)){excludedMusic++;continue;}await visit(file);continue;}
      if(!item.isFile()||!AUDIO[path.extname(item.name).toLowerCase()]||musicFile(relative))continue;
      pending.push({file,relative,name:item.name});if(pending.length>100000)throw Error('素材过多，请选择较小的音效目录。');
    }}
    await visit(base);let cursor=0;
    await Promise.all(Array.from({length:12},async()=>{while(cursor<pending.length){const {file,relative,name}=pending[cursor++];const stat=await fs.promises.stat(file);if(!stat.size||stat.size>256*1024*1024)continue;found.push({id:sha(base+'\0'+relative+'\0'+stat.size+'\0'+stat.mtimeMs).slice(0,24),name,relative,bytes:stat.size,mtimeMs:stat.mtimeMs});}}));
    found.sort((a,b)=>a.relative.localeCompare(b.relative,'zh-CN'));root=base;loadEntries(found);lastError='';
    const temporary=path.join(directory,'library-index.json.'+process.pid+'.tmp');
    await fs.promises.writeFile(temporary,JSON.stringify({version:1,root:base,entries:found}));await fs.promises.rename(temporary,path.join(directory,'library-index.json'));
    await fs.promises.writeFile(path.join(directory,'library-settings.json'),JSON.stringify({version:1,root:base}));
    return {...await status(),scanning:false,excludedMusicFolders:excludedMusic};
  })().catch(error=>{lastError=error.code==='ENOENT'?'素材目录不可用，请选择本机音效文件夹。':error.message;throw Error(lastError);}).finally(()=>{scanning=null;});return scanning;
}
function search({eventId='',query='',context='',exclude=[],limit=8}={}){
  if(typeof eventId!=='string'||typeof query!=='string'||query.length>200||typeof context!=='string'||context.length>1000||!Array.isArray(exclude)||exclude.length>200||!Number.isInteger(limit)||limit<1||limit>30)throw Error('音效检索条件无效。');
  const event=definitions.events.find(item=>item.id===eventId);if(eventId&&!event)throw Error('音效类型无效。');
  const terms=normalize(query).split(/\s+/).filter(s=>s.length>1).slice(0,16);
  const intent=normalize(query),historical=/古代|三国|武侠|历史|ancient|medieval|historical/.test(context+' '+intent);
  let required,extra=[];
  if(eventId==='horse'&&/hoof|gallop|trot|马蹄|马跑|骑行|经过|奔跑/.test(intent)){required=/hoof|hooves|gallop|trot|马蹄|马跑|马奔跑/;extra=['hoof','hooves','gallop','trot','马蹄','马跑'];}
  if(eventId==='cloth'){required=/cloth|fabric|clothes|rustle|flutter|布料|衣服|衣物|军旗|旗帜|披风|床单/;extra=['衣服','床单','披风','rustle','flutter'];}
  if(eventId==='sword'&&/swing|swish|whoosh|挥|破风/.test(intent)){required=/swing|swish|swoosh|whoosh|挥|破风/;extra=['swish','swoosh','whoosh','挥动','破风'];}
  if(eventId==='metal'&&/movement|rattle|活动|轻响/.test(intent)){required=/armor|armour|chainmail|rattle|metal.*movement|盔甲|铠甲|甲片|金属.*摩擦/;extra=['rattle','铠甲','甲片','摩擦'];}
  if(eventId==='texture'&&/metal|bronze|金属/.test(intent)){required=/friction|resonan|scrap|rub|金属.*摩擦|金属.*共鸣/;extra=['friction','resonance','摩擦','共鸣'];}
  if(eventId==='texture'&&/dust|granular|sand|砂尘|颗粒/.test(intent)){required=/dust|granular|sand|砂尘|风沙|沙粒|颗粒/;extra=['dust','sand','砂尘','风沙','颗粒'];}
  return entries.filter(entry=>!exclude.includes(entry.id)).map(entry=>{
    const text=normalize(entry.relative),name=normalize(entry.name),semantic=event?[...event.tags,...extra].filter(tag=>match(text,tag.toLowerCase())):[];
    const words=terms.filter(term=>match(text,term));
    const musical=event&&!['drone','texture','riser','whoosh','subhit'].includes(event.id)&&/\b(?:bass|percussion|melody|chord|bpm|music)\b|伴奏|乐曲|旋律|blade runner/.test(text);
    const mismatchMotion=event?.id==='metal'&&/swish|whoosh|fly by|掠过|挥动/.test(text);
    const weakFootstep=event?.id==='footstep'&&!/footsteps?|\bsteps\b|脚步|走路|行走/.test(text);
    const modern=historical&&/engine|motor|machine|laser|sci fi|spaceship|futuristic|gunshot|引擎|发动机|激光|枪声|未来科技/.test(text);
    const contextMismatch=eventId==='room'&&/engine|machine|server|motor|引擎|机房/.test(text)||eventId==='cloth'&&/couch|cusion|cushion|porcelain|plates|sofa|impact|沙发|瓷器|撞击/.test(text)||eventId==='wind'&&/whoosh|swoosh|transition|riser|转场/.test(text)||eventId==='riser'&&/orchestra|music|melod|piano|arpeggio|brass|string|管弦|旋律|钢琴/.test(name)||eventId==='horse'&&required&&/neigh|whinny|马叫|马鸣/.test(name);
    const mismatched=musical||mismatchMotion||weakFootstep||modern||contextMismatch||required&&!required.test(text)||event&&['drone','texture'].includes(event.id)&&/riser|whoosh|whip|上升|起势|转场/.test(text);
    const exact=event?.tags.some(tag=>normalize(path.basename(entry.name,path.extname(entry.name))).trim()===tag.toLowerCase())?8:0;
    return {entry,score:semantic.length*5+words.length*2+semantic.filter(term=>match(name,term)).length*2+exact,eligible:!mismatched&&(event?semantic.length>0:words.length>0||!terms.length)};
  }).filter(item=>item.eligible).sort((a,b)=>b.score-a.score||a.entry.relative.localeCompare(b.entry.relative,'zh-CN')).slice(0,limit).map(item=>({...publicEntry(item.entry),matchScore:item.score}));
}
async function audio(request,id){
  const entry=index.get(id);if(!entry)return Response.json({message:'音效已不在当前索引，请重新扫描素材库。'},{status:404});
  const file=path.resolve(root,entry.relative);if(!inside(root,file))return new Response(null,{status:403});
  let real,handle;try{real=await fs.promises.realpath(file);if(!inside(root,real))return new Response(null,{status:403});handle=await fs.promises.open(real,'r');const stat=await handle.stat();
    if(!stat.isFile()||stat.size!==entry.bytes||stat.mtimeMs!==entry.mtimeMs){await handle.close();return Response.json({message:'音效文件发生变化，请重新扫描。'},{status:409});}
    const range=parseRange(request.headers.get('range'),stat.size);if(range===false){await handle.close();return new Response(null,{status:416,headers:{'Content-Range':`bytes */${stat.size}`}});}
    const headers={'Content-Type':AUDIO[path.extname(file).toLowerCase()],'Content-Length':String(range?range.end-range.start+1:stat.size),'Accept-Ranges':'bytes','Cache-Control':'no-store, private','X-Content-Type-Options':'nosniff'};
    if(range)headers['Content-Range']=`bytes ${range.start}-${range.end}/${stat.size}`;
    const stream=handle.createReadStream(range?{start:range.start,end:range.end}:{});handle=undefined;
    return new Response(Readable.toWeb(stream),{status:range?206:200,headers});
  }catch{if(handle)await handle.close().catch(()=>{});return Response.json({message:'无法读取音效，请检查素材盘是否在线。'},{status:404});}
}
async function handleLibrary(request,pathname){
  try{
    if(pathname==='/api/sound-effects/library')return Response.json(await status());
    if(pathname==='/api/sound-effects/library/scan')return Response.json(await scan());
    if(pathname==='/api/sound-effects/library/folder'){
      if(scanning)return Response.json({message:'正在扫描音效库，请完成后再更换目录。'},{status:409});
      if(!chooseFolder)return Response.json({message:'请在幕谱桌面版中选择素材目录。'},{status:409});
      const selected=await chooseFolder();if(!selected)return Response.json({cancelled:true});
      if(scanning)return Response.json({message:'正在扫描音效库，请完成后再更换目录。'},{status:409});
      root=await fs.promises.realpath(selected);loadEntries([]);return Response.json(await scan());
    }
    if(pathname==='/api/sound-effects/search'){
      return Response.json({assets:search(await readJSON(request,4096))});
    }
    const asset=/^\/api\/sound-effects\/assets\/([a-f0-9]{24})$/.exec(pathname);if(asset)return audio(request,asset[1]);
    return new Response(null,{status:404});
  }catch(error){return Response.json({message:error.message||'音效素材读取失败。'},{status:400});}
}
async function readJSON(request,maximum){
  const reader=request.body?.getReader();if(!reader)throw Error('请求为空。');const chunks=[];let bytes=0;
  try{while(true){const {value,done}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>maximum){await reader.cancel();throw Error('请求超过允许大小。');}chunks.push(Buffer.from(value));}}finally{reader.releaseLock();}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
module.exports={configureSoundEffects,handleLibrary,search,status,scan,musicFile,readJSON};
