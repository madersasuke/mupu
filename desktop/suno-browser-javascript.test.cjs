'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { sunoRuntimeEnvironment, embeddedSunoScript } = require('./runtime-paths.cjs');
const { testPythonCommand } = require('./test-python.cjs');

function python(input, program) {
  const command = testPythonCommand();
  const result = spawnSync(command.executable, [...command.args, '-c', program], {
    input, encoding: 'utf8', windowsHide: true, timeout: 15000, env: sunoRuntimeEnvironment({ env: process.env }),
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}

test('JavaScript passed to eval_js remains valid after the test Python decodes its strings', () => {
  const program = String.raw`
import ast, json, re, sys
tree = ast.parse(sys.stdin.read())
parents = {child: node for node in ast.walk(tree) for child in ast.iter_child_nodes(node)}
def expression(node, call):
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Mod):
        template = expression(node.left, call)
        return re.sub(r'%([sd])', lambda match: '"fixture"' if match[1] == 's' else '0', template)
    if isinstance(node, ast.Name):
        scope = parents[call]
        while not isinstance(scope, (ast.FunctionDef, ast.Module)):
            scope = parents[scope]
        assignments = [item for item in ast.walk(scope) if isinstance(item, ast.Assign)
          and item.lineno < call.lineno and any(isinstance(target, ast.Name) and target.id == node.id for target in item.targets)]
        if assignments:
            return expression(max(assignments, key=lambda item: item.lineno).value, call)
    raise RuntimeError('Uncovered JavaScript expression at line ' + str(call.lineno))
snippets = [{'line': node.lineno, 'source': expression(node.args[0], node)} for node in ast.walk(tree)
  if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == 'eval_js']
print(json.dumps(snippets, ensure_ascii=True))
`;
  for (const filename of ['suno-browser.py', 'suno-browser-arrange.py']) {
    const snippets = python(fs.readFileSync(path.join(__dirname, filename), 'utf8'), program);
    assert.ok(snippets.length > 0, `${filename} must contain browser expressions`);
    for (const item of snippets) {
      assert.doesNotThrow(() => new vm.Script(item.source, { filename: `${filename}:${item.line}` }), `Python-decoded JavaScript: ${filename}:${item.line}`);
    }
  }
});

for (const validDialog of [true, false]) {
  test(`arrangement dry run ${validDialog ? 'verifies' : 'rejects changed'} upload chooser without a file selection or paid receipt`, () => {
    const program = String.raw`
import ast, json, sys
tree = ast.parse(sys.stdin.read())
functions = {node.name: node for node in tree.body if isinstance(node, ast.FunctionDef)}
main = [node for node in tree.body if isinstance(node, ast.Try)][-1]
events, paid = [], []
site = 'https://www.suno.cn/home/#/create?model=suno'
accept = '.mp3,.MP3,.wav,.WAV,.m4a,.M4A,.aac,.AAC'
def forbidden(name):
    def call(*args, **kwargs):
        paid.append(name)
        raise AssertionError('Forbidden dry-run operation: ' + name)
    return call
def report(stage, message, **kwargs):
    events.append({'event': 'report', 'stage': stage, **kwargs})
def click(selector):
    if selector != '.refer-upload-action':
        raise AssertionError('Unexpected dry-run click')
    events.append({'event': 'open_upload_dialog'})
def evaluate(expression):
    if "input[type=file]" in expression and '.length === 2' in expression:
        return True
    if "input[type=file]" in expression and '.map(e=>({' in expression:
        events.append({'event': 'read_upload_choices'})
        return [{'label': '\u666e\u901a\u4e0a\u4f20', 'accept': accept},
          {'label': '\u517c\u5bb9\u6027\u4f18\u5316\u4e0a\u4f20\uff0820\u79ef\u5206\uff09', 'accept': accept}]
    if '[role=dialog]' in expression:
        events.append({'event': 'read_visible_dialog'})
        return '\u9700\u989d\u5916\u652f\u4ed820\u79ef\u5206\u8fdb\u884c\u5904\u7406\n\u5931\u8d25\u5219\u4e0d\u6263\u8d39' if VALID_DIALOG else 'changed fee'
    raise AssertionError('Unexpected JavaScript in chooser preflight')
def wait(predicate, seconds, message):
    result = predicate()
    if not result:
        raise RuntimeError(message)
    return result
namespace = {'state': {'attempted': False}, 'job_id': 'fixture-job', 'SITE_URL': site,
  'APP_TIMEOUT': 1, 'dry_run': True, 'list_tabs': lambda: [], 'new_tab': lambda url: 'fixture-tab',
  'switch_tab': forbidden('switch_tab'), 'is_official_suno_url': lambda url: url == site,
  'report': report, 'focus_browser': lambda enabled: events.append({'event': 'focus_emulation', 'enabled': enabled}),
  'wait_for_load': lambda: None, 'wait_until': wait,
  'current_owned_suno_tab': lambda: {'targetId': 'fixture-tab', 'url': site},
  'require_owned_suno_page': lambda: events.append({'event': 'verify_owned_tab'}),
  'prepare_custom_form': lambda: events.append({'event': 'prepare_form'}),
  'click_selector': click, 'eval_js': evaluate,
  'atomic_json': forbidden('write_receipt'), 'cdp': forbidden('cdp_file_selection'),
  'upload_compatibility_once': forbidden('paid_upload'), 'ready_arrangement_form': forbidden('prepare_paid_generation')}
module = ast.Module(body=[functions['fail'], functions['preflight_upload_dialog'], main], type_ignores=[])
outcome = 'returned'
try:
    exec(compile(module, '<actual-arrangement-dry-run>', 'exec'), namespace)
except SystemExit as exc:
    outcome = 'exit-' + str(exc.code)
except RuntimeError:
    outcome = 'rejected'
print(json.dumps({'events': events, 'paid': paid, 'outcome': outcome}, ensure_ascii=True))
`.replaceAll('VALID_DIALOG', validDialog ? 'True' : 'False');
    const result = python(fs.readFileSync(path.join(__dirname, 'suno-browser-arrange.py'), 'utf8'), program);
    assert.deepEqual(result.paid, []);
    assert.equal(result.events.filter(item => item.event === 'open_upload_dialog').length, 1);
    assert.equal(result.events.filter(item => item.event === 'read_upload_choices').length, 1);
    assert.equal(result.events.filter(item => item.event === 'read_visible_dialog').length, 1);
    assert.equal(result.outcome, validDialog ? 'exit-0' : 'rejected');
    const ready = result.events.find(item => item.stage === 'ready');
    if (validDialog) {
      assert.equal(ready.dryRun, true);
      assert.equal(ready.uploadDialogVerified, true);
    } else assert.equal(ready, undefined);
    assert.deepEqual(result.events.filter(item => item.event === 'focus_emulation').at(-1), { event: 'focus_emulation', enabled: false });
  });
}

test('embedded background click evaluates once with a user gesture and never retries or uses native mouse events', () => {
  const program = String.raw`
import ast, json, sys
tree = ast.parse(sys.stdin.read())
function = next(node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name == 'click_at_xy')
results = []
for name, button, clicks, reply in [('success', 'left', 1, {'result': {'value': True}}),
  ('false', 'left', 1, {'result': {'value': False}}), ('missing', 'left', 1, {}),
  ('exception', 'left', 1, {'result': {'value': True}, 'exceptionDetails': {'text': 'fixture failure'}}),
  ('uncertain', 'left', 1, 'raise'), ('right', 'right', 1, {}), ('double', 'left', 2, {})]:
    calls = []
    def cdp(method, **kwargs):
        calls.append({'method': method, **kwargs})
        if method != 'Runtime.evaluate':
            raise AssertionError('Native mouse events are forbidden')
        if reply == 'raise':
            raise RuntimeError('Runtime evaluation result unavailable')
        return reply
    def js(*args, **kwargs):
        raise AssertionError('A second evaluation path is forbidden')
    namespace = {'_mupu_json': json, 'js': js, 'cdp': cdp}
    exec(compile(ast.Module(body=[function], type_ignores=[]), '<actual-embedded-click>', 'exec'), namespace)
    outcome = 'completed'
    try:
        namespace['click_at_xy'](17, 29, button=button, clicks=clicks)
    except RuntimeError:
        outcome = 'rejected'
    results.append({'name': name, 'outcome': outcome, 'calls': calls})
print(json.dumps(results))
`;
  const results = python(embeddedSunoScript('', true), program);
  for (const item of results) {
    assert.equal(item.outcome, item.name === 'success' ? 'completed' : 'rejected', item.name);
    assert.equal(item.calls.length, ['right', 'double'].includes(item.name) ? 0 : 1, item.name);
    assert.equal(item.calls.filter(call => call.method === 'Input.dispatchMouseEvent').length, 0);
    for (const call of item.calls) {
      assert.equal(call.method, 'Runtime.evaluate');
      assert.equal(call.userGesture, true);
      assert.equal(call.returnByValue, true);
      assert.doesNotThrow(() => new vm.Script(call.expression));
    }
  }
  const expression = results[0].calls[0].expression;
  const events = [];
  const button = { isConnected: true, closest: () => null,
    focus: () => events.push('focus'), click: () => events.push('click') };
  assert.equal(vm.runInNewContext(expression, { document: { elementFromPoint: (x, y) => {
    assert.equal(x, 17); assert.equal(y, 29); return button;
  } } }), true);
  assert.deepEqual(events, ['focus', 'click']);
  events.length = 0;
  button.closest = () => ({});
  assert.equal(vm.runInNewContext(expression, { document: { elementFromPoint: () => button } }), false);
  assert.deepEqual(events, [], 'a disabled target must not receive focus or a click');
});

test('infill uses one trusted click only after a loaded real selection and an unobstructed hit test',()=>{
  const program=String.raw`
import ast,json,sys
tree=ast.parse(sys.stdin.read())
functions={n.name:n for n in tree.body if isinstance(n,ast.FunctionDef)}
results=[]
for mode in ['valid','covered','not-ready','lost-release']:
    calls=[]
    def verify():
        if mode=='not-ready': raise RuntimeError('Missing real waveform region')
    def cdp(method,**kwargs):
        calls.append({'method':method,**kwargs})
        if mode=='lost-release' and kwargs['type']=='mouseReleased':raise RuntimeError('unknown')
    def fail(message):raise RuntimeError(message)
    scope={'verify_infill_form':verify,'eval_js':lambda code:None if mode=='covered' else {'x':17,'y':29},'cdp':cdp,'fail':fail}
    exec(compile(ast.Module(body=[functions['click_infill_submit_once']],type_ignores=[]),'<actual-infill-click>','exec'),scope)
    outcome='ok'
    try:scope['click_infill_submit_once']()
    except RuntimeError:outcome='stopped'
    results.append({'mode':mode,'calls':calls,'outcome':outcome})
print(json.dumps(results))
`;
  const results=python(fs.readFileSync(path.join(__dirname,'suno-browser.py'),'utf8'),program);
  for(const row of results){
    assert.equal(row.calls.length,['valid','lost-release'].includes(row.mode)?3:0);
    assert.equal(row.calls.filter(c=>c.type==='mousePressed').length,['valid','lost-release'].includes(row.mode)?1:0);
    assert.equal(row.outcome,row.mode==='valid'?'ok':'stopped');
  }
});

test('infill preflight rejects a fake enabled form, wrong times and overflow before any paid click',()=>{
  const program=String.raw`
import ast,json,sys
tree=ast.parse(sys.stdin.read());functions={n.name:n for n in tree.body if isinstance(n,ast.FunctionDef)}
base={'waveReady':True,'selectionReady':True,'sameLength':True,'rangeSeconds':[31,45],
 'audioDuration':65,'lyric':'[Instrumental Break: Strings]','style':'Dark epic','submitText':'提交任务','submitDisabled':False,'styleMaxLength':100}
results=[]
for patch in [{},{'waveReady':False},{'selectionReady':False},{'rangeSeconds':[0,0]},{'sameLength':False},{'styleMaxLength':3}]:
    form={**base,**patch}
    def fail(message):raise RuntimeError(message)
    scope={'infill_form_state':lambda:form,'infill_lyrics':base['lyric'],'prompt':base['style'],'infill_start':31,'infill_end':45,'fail':fail}
    exec(compile(ast.Module(body=[functions['verify_infill_form']],type_ignores=[]),'<actual-infill-form>','exec'),scope)
    try:scope['verify_infill_form']();results.append(True)
    except RuntimeError:results.append(False)
for length in (1000,1001):
    form={**base,'style':'x'*length,'styleMaxLength':-1};scope['prompt']=form['style']
    try:scope['verify_infill_form']();results.append(True)
    except RuntimeError:results.append(False)
    assert len(form['style'])==length
print(json.dumps(results))
`;
  assert.deepEqual(python(fs.readFileSync(path.join(__dirname,'suno-browser.py'),'utf8'),program),[true,false,false,false,false,false,true,false]);
});

test('completed native infill cards use bound song metadata when the old duration DOM tag is absent',async()=>{
  const program=String.raw`import ast,json,sys
tree=ast.parse(sys.stdin.read())
fn=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='cards')
print(json.dumps(fn.body[0].value.values[0].args[0].value))`;
  const code=python(fs.readFileSync(path.join(__dirname,'suno-browser.py'),'utf8'),program);
  const rows=[{title:'[00:25.6-00:36.3] Theme',date:'2026-11-14 10:15:56',prompt:'Dark orchestra'},
    {title:'[00:25.6-00:36.3] Theme',date:'2026-11-14 10:15:56',prompt:'Dark orchestra'}];
  const elements=rows.map(row=>({innerText:row.title,querySelector:selector=>({textContent:({'.song-title':row.title,'.song-meta':row.date,'.song-tags':row.prompt})[selector]||''})}));
  const list=rows.map((row,i)=>({index:{serial_no:'verified-'+i,status:2},detail:{title:row.title,duration:12.76}}));
  const result=await vm.runInNewContext(code.replace('await import(script.src)','await loadModule(script.src)'),{
    document:{querySelectorAll:selector=>selector.includes('.song-item')?elements:[{src:'/assets/index-fixture.js'}]},
    loadModule:async()=>({songList:list})});
  assert.deepEqual(JSON.parse(JSON.stringify(result)).map(c=>({id:c.serialNo,duration:c.duration})),[
    {id:'verified-0',duration:'00:12'},{id:'verified-1',duration:'00:12'}]);
});

test('infill waits for an identified works baseline before clicking and persists a late page error without retry',()=>{
    const program=String.raw`
import ast,contextlib,io,json,sys,uuid
from datetime import datetime,timezone
tree=ast.parse(sys.stdin.read());functions={n.name:n for n in tree.body if isinstance(n,ast.FunctionDef)}
main=[n for n in tree.body if isinstance(n,ast.Try)][-1]
module=ast.Module(body=[functions[n] for n in ('report','fail','wait_until','wait_for_infill_baseline','infill_submission_state')]+[main],type_ignores=[])
results=[]
for scenario in ('empty-baseline','unidentified-baseline','late-error','style-limit'):
    events=[];polls=[0];checks=[0];prepared=[False]
    class Clock:
        now=0
        def monotonic(self):return self.now
        def sleep(self,seconds):self.now+=seconds
    state={'id':'job','attempted':False,'tabId':'tab'}
    def forbidden(*args,**kwargs):raise AssertionError('No result query/download/retry is allowed after the error')
    def cards():
        polls[0]+=1
        if scenario=='empty-baseline':return []
        if scenario=='unidentified-baseline' or polls[0]==2:return [{'title':'old song'}]
        if polls[0]==1:return []
        return [{'serialNo':'old-song','title':'Old','date':'2026-11-14 10:00:00','prompt':'old style'}]
    def prepare(before):
        assert before and before[0]['serialNo']=='old-song';prepared[0]=True
        return {'timeText':'00:46.5 - 00:58.5','submitText':'Submit'}
    def evaluate(code):
        checks[0]+=1
        return {'hash':'#/edit/original?type=gen_infill','pending':checks[0]==1,
          'err':'' if checks[0]==1 else '风格流派长度不能超过1000个字符' if scenario=='style-limit' else 'Original server rejection: unsupported source model'}
    def observe(observer,receipt):
        if checks[0]>=2:raise RuntimeError('Final body read unavailable, must not replace original error')
    def click():events.append({'click':True});assert polls[0]>=3
    def atomic(file,value):events.append({'persisted':json.loads(json.dumps(value))})
    scope=dict(state=state,time=Clock(),datetime=datetime,timezone=timezone,uuid=uuid,json=json,
      progress_path='unused',atomic_json=atomic,job_id='job',APP_TIMEOUT=1,RESULT_TIMEOUT=100,POLL_SECONDS=2,
      list_tabs=lambda:[{'targetId':'tab','url':'https://www.suno.cn/home/#/create'}],switch_tab=lambda tab:None,
      focus_browser=lambda enabled:None,wait_for_load=lambda:None,
      current_tab=lambda:{'targetId':'tab','url':'https://www.suno.cn/home/#/create'},
      infill_mode=True,structure_mode=False,cards=cards,prepare_infill_form=prepare,dry_run=False,
      prompt='Full English style',prompt_hash='a'*64,job={'scoreSha256':'b'*64},
      infill_start=46.5,infill_end=58.5,ack_path='unused',
      read_json=lambda file:{'id':'job','attempted':True},click_infill_submit_once=click,
      start_infill_response_observer=lambda:{},observe_infill_response=observe,
      eval_js=evaluate,new_result_cards=forbidden,download_card=forbidden)
    with contextlib.redirect_stdout(io.StringIO()):
        try:exec(compile(module,'<actual-infill-main>','exec'),scope)
        except RuntimeError:pass
    clicks=sum(bool(e.get('click')) for e in events)
    if scenario in ('late-error','style-limit'):
        assert clicks==1 and checks[0]==2 and prepared[0]
        assert state['attempted'] is True and state['status']==('failed' if scenario=='style-limit' else 'unknown')
        assert state['receipt']['pageError']==('风格流派长度不能超过1000个字符' if scenario=='style-limit' else 'Original server rejection: unsupported source model')
        assert state['receipt']['status']==('validation_rejected' if scenario=='style-limit' else 'page_reported_error')
        assert any(e.get('persisted',{}).get('receipt',{}).get('pageError')==state['receipt']['pageError'] for e in events)
    else:
        assert clicks==0 and checks[0]==0 and not prepared[0]
        assert state['attempted'] is False and state['status']=='failed'
    results.append({'scenario':scenario,'clicks':clicks,'checks':checks[0],'status':state['status']})
print(json.dumps(results))
`;
    const results=python(fs.readFileSync(path.join(__dirname,'suno-browser.py'),'utf8'),program);
    assert.deepEqual(results.map(row=>row.clicks),[0,0,1,1]);
    assert.deepEqual(results.map(row=>row.status),['failed','failed','unknown','failed']);
  });

test('infill captures only its native replace response and distinguishes HTTP 200 business errors from success or ciphertext',()=>{
    const program=String.raw`
import ast,base64,json,re,sys
from urllib.parse import urlsplit
tree=ast.parse(sys.stdin.read());functions={n.name:n for n in tree.body if isinstance(n,ast.FunctionDef)}
module=ast.Module(body=[functions[n] for n in ('infill_response_summary','infill_response_failed','observe_infill_response')],type_ignores=[])
results=[]
for payload in [{'code':10001,'msg':'Not enough credits','token':'NEVER_KEEP'},
 {'code':200,'data':[{'index':{'serial_no':'123456'}},{'index':{'serial_no':'123457'}}],'headers':{'Authorization':'NEVER_KEEP'},'url':'NEVER_KEEP'},
 {'code':200,'data':'NEVER_KEEP'}, {'code':200,'data':{'code':500,'msg':'Unsupported source'}}]:
    own='https://www.suno.cn/api/v1/replace';calls=[];reports=[];receipt={}
    events=[{'session_id':'foreign','method':'Network.requestWillBeSent','params':{'requestId':'foreign','request':{'method':'POST','url':own}}},
      {'session_id':'foreign','method':'Network.responseReceived','params':{'requestId':'foreign','response':{'url':own,'status':200}}},
      {'session_id':'active','method':'Network.requestWillBeSent','params':{'requestId':'other','request':{'method':'POST','url':'https://www.suno.cn/api/auth/refresh'}}},
      {'session_id':'active','method':'Network.responseReceived','params':{'requestId':'other','response':{'url':'https://www.suno.cn/api/auth/refresh','status':200}}},
      {'session_id':'active','method':'Network.requestWillBeSent','params':{'requestId':'own','request':{'method':'POST','url':own,'headers':{'Authorization':'NEVER_KEEP'}}}},
      {'session_id':'active','method':'Network.responseReceived','params':{'requestId':'own','response':{'url':own,'status':200,'headers':{'secret':'NEVER_KEEP'}}}}]
    def cdp(method,**kwargs):
        calls.append((method,kwargs));assert method=='Network.getResponseBody' and kwargs=={'requestId':'own','session_id':'active'}
        return {'body':base64.b64encode(json.dumps(payload).encode()).decode(),'base64Encoded':True}
    def report(*args,**kwargs):reports.append(json.loads(json.dumps(kwargs)))
    def fail(message):raise RuntimeError(message)
    scope=dict(base64=base64,json=json,re=re,urlsplit=urlsplit,cdp=cdp,drain_events=lambda:list(events),report=report,fail=fail)
    exec(compile(module,'<actual-infill-response>','exec'),scope)
    observer={'session_id':'active','requests':set(),'pending':{},'completed':set()};failed=False
    try:scope['observe_infill_response'](observer,receipt)
    except RuntimeError:failed=True
    assert failed==(payload.get('code',0)>300 or isinstance(payload.get('data'),dict) and payload['data'].get('code',0)>300)
    assert len(calls)==1 and receipt['replaceResponse']['httpStatus']==200
    assert 'NEVER_KEEP' not in json.dumps(receipt)+json.dumps(reports)
    if isinstance(payload.get('data'),list):assert receipt['replaceResponse']['data']['serial_nos']==['123456','123457']
    if isinstance(payload.get('data'),str):assert receipt['replaceResponse']['bodyState']=='encrypted-or-unresolved'
    results.append(failed)
print(json.dumps(results))
`;
    assert.deepEqual(python(fs.readFileSync(path.join(__dirname,'suno-browser.py'),'utf8'),program),[true,false,false,true]);
  });
