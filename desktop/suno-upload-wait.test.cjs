'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const { testPythonCommand } = require('./test-python.cjs');

test('already-issued upload waits through omitted DOM fields, binds once, and never uploads again',()=>{
  const cli=testPythonCommand();
  const program=String.raw`
import ast,json,sys,re
from pathlib import Path
from datetime import datetime,timezone
from types import SimpleNamespace
tree=ast.parse(sys.stdin.read())
functions=[n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name in ('fail','source_duration_ok','wait_for_uploaded_source','card_signature')]
results=[]
for mode in ('bound','failed','timeout'):
    clock=[100.0]; events=[]; records=[]; polls=[0]
    def sleep(seconds): clock[0]+=seconds
    def read(expression):
        polls[0]+=1
        if polls[0]<=2 or mode=='timeout': return {}
        if mode=='failed': return {'sourceText':'上传失败'}
        return {'title':'draft-song.wav','duration':'00:00 / 00:58','whole':'整首歌曲 添加伴奏','playable':True,'sourceText':''}
    env=dict(re=re,Path=Path,datetime=datetime,timezone=timezone,
        time=SimpleNamespace(monotonic=lambda:clock[0],sleep=sleep),UPLOAD_TIMEOUT=8,
        draft_path=Path('draft-song.wav'),verified_duration=58.073,
        require_owned_suno_page=lambda:None,eval_js=read,
        close_upload_metadata=lambda:False,
        report=lambda stage,*a,**kw:events.append(stage),
        upload_receipt_path='existing-upload-receipt',
        atomic_json=lambda p,v:records.append(dict(v)))
    exec(compile(ast.Module(body=functions,type_ignores=[]),'<actual-upload-wait>','exec'),env)
    base={'title':'Same pair','date':'2026-10-23 20:00:00','prompt':'Same style','art':'https://cdn.example/one.jpg?v=1','duration':'00:58'}
    assert env['card_signature'](base) != env['card_signature'](dict(base,art='https://cdn.example/two.jpg'))
    assert env['card_signature'](base) == env['card_signature'](dict(base,art='https://cdn.example/one.jpg?v=2',duration='00:59'))
    receipt={'attemptId':'original-upload','clickIssued':True}
    outcome='bound'
    try: env['wait_for_uploaded_source'](receipt)
    except RuntimeError as error: outcome=str(error)
    results.append(dict(mode=mode,polls=polls[0],records=records,events=events,outcome=outcome))
print(json.dumps(results))
`;
  const r=spawnSync(cli.executable,[...cli.args,'-c',program],{input:fs.readFileSync(path.join(__dirname,'suno-browser-arrange.py'),'utf8'),encoding:'utf8',windowsHide:true,timeout:15000});
  assert.equal(r.status,0,r.stderr);
  const [bound,failed,timeout]=JSON.parse(r.stdout);
  assert.equal(bound.outcome,'bound');assert.equal(bound.polls,3);assert.equal(bound.records.length,1);
  assert.equal(bound.records[0].attemptId,'original-upload');assert.equal(bound.records[0].stage,'compatibility_upload_bound');
  assert.match(failed.outcome,/报告失败/);assert.equal(failed.records.length,0);
  assert.match(timeout.outcome,/超时/);assert.equal(timeout.records.length,0);
});

test('original ready twins without duration badges download once each; pending or ambiguous cards are rejected',()=>{
  const cli=testPythonCommand();
  const program=String.raw`
import ast,json,sys,hashlib,tempfile
from pathlib import Path
from datetime import datetime,timedelta
from types import SimpleNamespace
tree=ast.parse(sys.stdin.read())
names=('fail','card_signature','card_time','new_result_cards','download_card','collect_results')
functions=[n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name in names]
with tempfile.TemporaryDirectory() as temporary:
    clock=[100.0]; downloads=[]; saved={}; active=[None]; destination=[None]
    def sleep(seconds): clock[0]+=seconds
    def wait(predicate,seconds,message):
        if not predicate(): raise RuntimeError(message)
    def cdp(method,**kwargs):
        assert method=='Page.setDownloadBehavior'
        if kwargs['behavior']=='allow': destination[0]=Path(kwargs['downloadPath'])
    def menu(index,art): active[0]=index; return 'menu-'+str(index)
    def click(menu_id,label):
        if label=='下载导出': return 'submenu-'+str(active[0])
        assert label=='下载音频'
        downloads.append(active[0])
        (destination[0]/'track.mp3').write_bytes(bytes([active[0]+1])*40000)
    def card(title,art,date,index):
        return dict(title=title,art=art,date=date,index=index,prompt='same style',duration='',disabled=False,playable=True)
    before=[card('Previous pair','https://cdn/old-a.jpg','2026-10-21 10:02:13',2),card('Previous pair','https://cdn/old-b.jpg','2026-10-21 10:02:13',3)]
    current=[card('Original job','https://cdn/new-a.jpg','2026-10-23 23:47:35',0),card('Original job','https://cdn/new-b.jpg','2026-10-23 23:47:35',1)]+before
    env=dict(json=json,hashlib=hashlib,datetime=datetime,timedelta=timedelta,
        time=SimpleNamespace(monotonic=lambda:clock[0],sleep=sleep),
        work_dir=Path(temporary),RESULT_TIMEOUT=8,DOWNLOAD_TIMEOUT=8,POLL_SECONDS=1,
        song_title='Original job',prompt_hash='p',draft_hash='d',
        generation_receipt_path='receipt',result_path='result',
        cards=lambda:current,require_owned_suno_page=lambda:None,
        atomic_json=lambda p,v:saved.update({p:dict(v)}),report=lambda *a,**kw:None,
        cdp=cdp,click_card_menu=menu,click_matching=click,eval_js=lambda expression:True,wait_until=wait)
    exec(compile(ast.Module(body=functions,type_ignores=[]),'<actual-result-collector>','exec'),env)
    submitted=datetime(2026,10,23,23,47,33)
    result=env['collect_results'](before,submitted,{'attemptId':'original'})
    assert downloads==[0,1]
    assert len(result['candidates'])==2 and len({c['sha256'] for c in result['candidates']})==2
    assert saved['receipt']['attemptId']=='original' and saved['receipt']['stage']=='result_ready'
    assert saved['result']['exactDurationNeedsVerification'] is True
    current[0]['disabled']=True
    assert env['new_result_cards'](before,submitted)==[]
    try: env['download_card'](current[0]); raise AssertionError('Pending card accepted')
    except RuntimeError: pass
    current[0]['disabled']=False; current.insert(0,dict(current[0]))
    assert env['new_result_cards'](before,submitted)==[]
    try: env['download_card'](current[0]); raise AssertionError('Ambiguous card accepted')
    except RuntimeError: pass
    assert downloads==[0,1]
print(json.dumps({'completed':True}))
`;
  const r=spawnSync(cli.executable,[...cli.args,'-c',program],{input:fs.readFileSync(path.join(__dirname,'suno-browser-arrange.py'),'utf8'),encoding:'utf8',windowsHide:true,timeout:15000});
  assert.equal(r.status,0,r.stderr);assert.equal(JSON.parse(r.stdout).completed,true);
});
