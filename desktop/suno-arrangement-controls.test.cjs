'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const { testPythonCommand } = require('./test-python.cjs');

test('preview form uses actual UTF16 maxlength, preserves unlimited full input and accepts the observed upload range',()=>{
  const cli=testPythonCommand();
  const program=String.raw`
import ast,json,re,sys,math
tree=ast.parse(sys.stdin.read())
functions=[n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name in ('fail','prepare_custom_form')]
bound=[10];filled=[];reported=[]
def evaluate(expression):
    if 'maxLength' in expression:return bound[0]
    if 'model-select-item.active' in expression:return '自定义模式'
    if 'model-select-item' in expression:return True
    if 'custom-layout__advanced-trigger' in expression:return 'true'
    if 'refer-operation-chip' in expression:return '添加伴奏'
    if 'refer-operation-card' in expression:return '上传音频支持 20 到 480 秒'
    raise AssertionError(expression)
env=dict(re=re,json=json,APP_TIMEOUT=1,eval_js=evaluate,wait_until=lambda condition,*args:condition(),
 arrangement_controls_state=lambda:dict(modelVersion='苏诺V6'),fill_selector=lambda selector,value:filled.append(value),
 form_state=lambda:dict(prompt=filled[-1]),report=lambda *args,**kw:reported.append(kw))
exec(compile(ast.Module(body=functions,type_ignores=[]),'<actual-preview-form>','exec'),env)
env['prompt']='🎵'*4+'配乐'
bound[0]=8
try:env['prepare_custom_form']();raise AssertionError('UTF16 overflow was accepted')
except RuntimeError:pass
assert not filled
bound[0]=10;env['prepare_custom_form']();assert filled[-1]==env['prompt']
assert reported[-1]['promptUtf16Length']==10
env['prompt']='完整配乐🎵'*6000;bound[0]=-1;env['prepare_custom_form']()
assert filled[-1]==env['prompt']
guard=next(n for n in tree.body if isinstance(n,ast.If) and 'verified_duration < 20' in ast.unparse(n.test))
for seconds,invalid in [(19.99,True),(20,False),(213,False),(480,False),(480.01,True)]:
    assert eval(compile(ast.Expression(guard.test),'<actual-upload-range>','eval'),dict(math=math,verified_duration=seconds,draft_duration=seconds))==invalid
print(json.dumps(dict(passed=True,utf16=True,unlimited=True,maximumSeconds=480)))
`;
  const result=spawnSync(cli.executable,[...cli.args,'-c',program],{input:fs.readFileSync(path.join(__dirname,'suno-browser-arrange.py'),'utf8'),encoding:'utf8',windowsHide:true,timeout:15000});
  assert.equal(result.status,0,result.stderr||result.stdout);
  assert.equal(JSON.parse(result.stdout).passed,true);
});

test('preview controls set exact slider values, disable maximum mode, and reject changed readback',()=>{
  const cli=testPythonCommand();
  const program=String.raw`
import ast,json,re,sys
from types import SimpleNamespace
tree=ast.parse(sys.stdin.read())
names=('fail','wait_until','press_control_key','set_arrangement_slider','verify_arrangement_controls','configure_arrangement_controls','close_upload_metadata')
functions=[n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name in names]
constant=next(n for n in tree.body if isinstance(n,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='ARRANGEMENT_CONTROLS' for t in n.targets))
clock=[0];log=[];current=[0.5];maximum=[1.0];increment=[0.01]
def cdp(method,**kw):
    log.append((method,kw))
    if method=='Input.dispatchKeyEvent' and kw['type']=='keyDown':
        if kw['key']=='Home': current[0]=0
        elif kw['key']=='End': current[0]=maximum[0]
        elif kw['key']=='ArrowRight': current[0]=round(min(maximum[0],current[0]+increment[0]),8)
        else: raise AssertionError('Unexpected key')
    elif method not in ('Input.dispatchKeyEvent','DOM.focus','DOM.scrollIntoViewIfNeeded'):
        raise AssertionError('Unexpected browser action')
def evaluate(expression):
    if 'all=document.querySelectorAll' in expression:return dict(min=0,max=maximum[0],value=current[0],disabled='false')
    if 'aria-valuenow' in expression:return current[0]
    raise AssertionError('Uncovered expression')
env=dict(json=json,re=re,eval_js=evaluate,node_for=lambda selector:7,cdp=cdp,
 time=SimpleNamespace(monotonic=lambda:clock[0],sleep=lambda s:clock.__setitem__(0,clock[0]+s)))
exec(compile(ast.Module(body=[constant]+functions,type_ignores=[]),'<actual-controls>','exec'),env)
for label,target,bound,step in [('音频参考度',0.3,1,.01),('风格参考度',1,1,.01),('怪异参考度',.6,.85,.01),('多样性',3,4,1)]:
    current[0]=.5;maximum[0]=bound;increment[0]=step
    env['set_arrangement_slider'](label,target)
    assert current[0]==target
assert all(item[0]!='Input.dispatchMouseEvent' for item in log)
valid=dict(modelVersion='苏诺V6 (稳定精准，适合高质量成品创作)',audioReference=.3,styleReference=1,
 weirdness=.6,maxMode='false',diversity=0,diversityLabel='关闭')
env['verify_arrangement_controls'](valid)
for key,value in [('modelVersion','苏诺V5'),('audioReference',.5),('styleReference',.5),('weirdness',.5),('maxMode','true'),('diversity',3),('diversityLabel','极高（大胆探索）')]:
    try:env['verify_arrangement_controls'](dict(valid,**{key:value}));raise AssertionError('Changed setting accepted: '+key)
    except RuntimeError:pass
state=dict(valid,maxMode='true');events=[]
def click(selector):
    assert '最大模式' in selector;events.append('maximum-off');state['maxMode']='false'
env.update(close_upload_metadata=lambda:events.append('dismiss-recognition'),
 eval_js=lambda expression:'true',arrangement_controls_state=lambda:dict(state),click_selector=click,
 set_arrangement_slider=lambda label,value:events.append((label,value)))
assert env['configure_arrangement_controls']()==valid
assert events[0:2]==['dismiss-recognition','maximum-off'] and len(events)==6
print(json.dumps(dict(passed=True,sliders=4,rejectedChanges=7,maximumDisabled=True)))
`;
  const r=spawnSync(cli.executable,[...cli.args,'-c',program],{input:fs.readFileSync(path.join(__dirname,'suno-browser-arrange.py'),'utf8'),encoding:'utf8',windowsHide:true,timeout:15000});
  assert.equal(r.status,0,r.stderr||r.stdout);assert.equal(JSON.parse(r.stdout).passed,true);
});

test('upload recognition closes only its identified Close button and never copies lyrics or style',()=>{
  const cli=testPythonCommand();
  const program=String.raw`
import ast,json,sys
tree=ast.parse(sys.stdin.read())
functions=[n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name in ('fail','close_upload_metadata')]
results=[]
for target in (None,{'ambiguous':True},{'x':10,'y':20,'blocked':True},{'x':10,'y':20,'blocked':False}):
    clicks=[]
    env=dict(require_owned_suno_page=lambda:None,eval_js=lambda expression:target,
      click_at_xy=lambda x,y:clicks.append((x,y)))
    exec(compile(ast.Module(body=functions,type_ignores=[]),'<actual-metadata-dismissal>','exec'),env)
    try:closed=env['close_upload_metadata']()
    except RuntimeError:closed=False
    assert clicks==([(10,20)] if target and not target.get('ambiguous') and not target.get('blocked') else [])
    results.append(dict(closed=closed,clicks=clicks))
print(json.dumps(results))
`;
  const r=spawnSync(cli.executable,[...cli.args,'-c',program],{input:fs.readFileSync(path.join(__dirname,'suno-browser-arrange.py'),'utf8'),encoding:'utf8',windowsHide:true,timeout:15000});
  assert.equal(r.status,0,r.stderr||r.stdout);assert.equal(JSON.parse(r.stdout).filter(x=>x.closed).length,1);
});
