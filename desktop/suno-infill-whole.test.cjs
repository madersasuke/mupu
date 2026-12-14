'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {spawnSync} = require('node:child_process');
const { sunoRuntimeEnvironment } = require('./runtime-paths.cjs');
const { testPythonCommand } = require('./test-python.cjs');

const source = fs.readFileSync(path.join(__dirname, 'suno-browser.py'), 'utf8');
function python(program) {
  const cli = testPythonCommand();
  const result = spawnSync(cli.executable, [...cli.args, '-c', program], {
    input: source, encoding: 'utf8', windowsHide: true, timeout: 15000,
    env: sunoRuntimeEnvironment({env: process.env}),
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}

test('infill obtains each native whole once, persists parent-bound IDs and reconciles an unknown click without replay', () => {
    const result = python(String.raw`
import ast, hashlib, json, os, re, sys, tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
tree=ast.parse(sys.stdin.read());functions={n.name:n for n in tree.body if isinstance(n,ast.FunctionDef)}
names=('atomic_json','read_json','card_signature','card_time','new_native_whole_card','ready_duration','native_whole_card')
module=ast.Module(body=[functions[n] for n in names],type_ignores=[])
out=[]
for scenario in ('two-wholes','lost-release','lost-before-click','pending','ambiguous','corrupt'):
  with tempfile.TemporaryDirectory() as directory:
    rows=[{'serialNo':'fragment-a','title':'Region','date':datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
      'prompt':'Dark orchestra','duration':'00:12','type':'replace-section','parentSerialNo':'original','taskStatus':2},
      {'serialNo':'fragment-b','title':'Region','date':datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
      'prompt':'Dark orchestra','duration':'00:12','type':'gen_infill','parentSerialNo':'original','taskStatus':2}]
    fragments=[dict(c) for c in rows];events=[];target=[];failed=[False]
    class Clock:
      now=0
      def monotonic(self):return self.now
      def sleep(self,seconds):self.now+=seconds
    def fail(message):raise RuntimeError(message)
    def report(*args,**kwargs):events.append({'event':'persist','accepted':bool(kwargs.get('receipt',{}).get('wholeActions',{}))})
    def box(serial):target[:]=[serial];return {'x':17,'y':29}
    def cdp(method,**kwargs):
      events.append({'event':'input',**kwargs})
      ledgers=list(Path(directory).glob('native-whole-*.json'))
      assert ledgers and any(json.loads(p.read_text(encoding='utf-8'))['sourceSerialNo']==target[0] for p in ledgers)
      if scenario=='lost-before-click':raise RuntimeError('unknown before click')
      if kwargs['type']=='mouseReleased':
        full={'serialNo':'whole-'+target[0],'title':'Region','date':datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
          'prompt':'Dark orchestra','duration':'01:04','type':'concat' if target[0]=='fragment-a' else 'concat_infilling',
          'parentSerialNo':target[0],'taskStatus':1 if scenario=='pending' else 2}
        rows.insert(0,full)
        if scenario=='ambiguous':rows.insert(0,{**full,'serialNo':'another-whole'})
        if scenario=='lost-release' and not failed[0]:failed[0]=True;raise RuntimeError('unknown release reply')
    scope=dict(hashlib=hashlib,json=json,os=os,re=re,datetime=datetime,timedelta=timedelta,timezone=timezone,
      work_dir=Path(directory),job_id='job',INFILL_FRAGMENT_TYPES=('replace-section','gen_infill'),
      INFILL_WHOLE_TYPES=('concat','concat_infilling'),RESULT_TIMEOUT=3,POLL_SECONDS=1,time=Clock(),
      cards=lambda:list(rows),native_whole_click_box=box,cdp=cdp,fail=fail,report=report)
    exec(compile(module,'<actual-native-whole>','exec'),scope)
    receipt={};outcomes=[]
    if scenario=='corrupt':
      ledger=Path(directory)/('native-whole-'+hashlib.sha256(b'fragment-a').hexdigest()[:20]+'.json');ledger.write_text('{')
    for fragment in fragments if scenario=='two-wholes' else fragments[:1]:
      try:outcomes.append(scope['native_whole_card'](fragment,receipt)['serialNo'])
      except RuntimeError:outcomes.append('unknown')
    before=len([e for e in events if e['event']=='input'])
    if scenario in ('two-wholes','lost-release','lost-before-click'):
      try:recovered=scope['native_whole_card'](fragments[0],receipt)['serialNo']
      except RuntimeError:recovered='unknown'
      assert len([e for e in events if e['event']=='input'])==before,'recovery must never click again'
      assert recovered==('unknown' if scenario=='lost-before-click' else 'whole-fragment-a')
    actions=[json.loads(p.read_text(encoding='utf-8')) for p in Path(directory).glob('native-whole-*.json')] if scenario!='corrupt' else []
    if scenario=='two-wholes':
      assert outcomes==['whole-fragment-a','whole-fragment-b']
      assert len(actions)==2 and all(a['status']=='completed' for a in actions)
      assert {a['sourceSerialNo']:a['acceptedSerialNo'] for a in actions}=={'fragment-a':'whole-fragment-a','fragment-b':'whole-fragment-b'}
      assert before==6
    if scenario=='lost-release':assert outcomes==['unknown'] and actions[0]['status']=='completed' and before==3
    if scenario=='lost-before-click':assert actions[0]['status']=='unknown' and before==1
    if scenario=='pending':assert outcomes==['unknown'] and actions[0]['status']=='accepted' and actions[0]['acceptedSerialNo']=='whole-fragment-a'
    if scenario=='ambiguous':assert outcomes==['unknown'] and actions[0]['status']=='unknown' and 'acceptedSerialNo' not in actions[0]
    if scenario=='corrupt':assert outcomes==['unknown'] and before==0
    # A matching title and time cannot bind another fragment's whole result.
    assert scope['new_native_whole_card']([], [{'serialNo':'wrong','title':'Region','date':datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
      'type':'concat','parentSerialNo':'somebody-else'}], 'fragment-a', datetime.now()) is None
    out.append({'scenario':scenario,'inputEvents':before,'outcomes':outcomes})
print(json.dumps(out))
`);
    assert.equal(result.length, 6);
    assert.deepEqual(result[0].outcomes, ['whole-fragment-a', 'whole-fragment-b']);
  });

test('native whole click uses the verified serial-bound card and rejects an obstruction, duplicate or changed button', () => {
    const code = python(String.raw`
import ast,json,sys
tree=ast.parse(sys.stdin.read());fn=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='native_whole_click_box')
print(json.dumps(fn.body[0].value.args[0].left.value % json.dumps('fragment-b')))
`);
    for (const scenario of ['valid', 'covered', 'duplicate', 'wrong-label']) {
      const button = {textContent:scenario === 'wrong-label' ? '其他操作' : '获取整首歌',
        getAttribute:() => null, scrollIntoView:() => {}, getBoundingClientRect:() => ({x:10,y:20,width:20,height:10}),
        contains:() => false};
      const row = {getAttribute:() => 'fragment-b', querySelector:() => button};
      const result = vm.runInNewContext(code, {document:{
        querySelectorAll:() => scenario === 'duplicate' ? [row,row] : [row],
        elementFromPoint:() => scenario === 'covered' ? {} : button,
      }});
      assert.equal(result !== null, scenario === 'valid', scenario);
      if (result) assert.deepEqual(JSON.parse(JSON.stringify(result)), {x:20,y:25});
    }
  });
