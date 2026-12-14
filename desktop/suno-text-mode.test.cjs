'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { testPythonCommand } = require('./test-python.cjs');

test('structure route selects Custom, preserves the full style, enables instrumental, and rejects audio inputs', () => {
  const cli = testPythonCommand();
  const program = String.raw`
import ast,json,re,sys
source=sys.stdin.read()
tree=ast.parse(source)
functions={n.name:n for n in tree.body if isinstance(n,ast.FunctionDef)}
module=ast.Module(body=[functions[n] for n in ('valid_creation_fee','text_form_state','verify_text_form','prepare_text_form')],type_ignores=[])
cases=[]
for name,changes in [('from-text',{}),('already-custom',{'mode':'自定义模式','pure':'true'}),
  ('long-description',{'promptText':'Orchestral cinematic instrumental. '*1200}),
  ('actual-field-limit',{'maxLength':8}),('utf16-field-limit',{'maxLength':2,'promptText':'🎵x'}),
  ('truncated',{'truncate':True}),('missing-mode',{'found':False}),('switch-failed',{'switch':False}),
  ('missing-pure',{'pure':None,'toggle':False}),('wrong-fee',{'fee':'创作（2首/20）'}),
  ('disabled',{'createDisabled':True}),('stale-audio',{'source':'old-preview.wav'}),
  ('selected-file',{'selectedFiles':1}),('audio-operation',{'operation':['添加伴奏']})]:
    form=dict(mode='文生音乐',prompt='',maxLength=-1,pure='false',fee='创作（2首/10）',createDisabled=False,
      source='',operation=[],selectedFiles=0)
    form.update({k:v for k,v in changes.items() if k in form})
    prompt=changes.get('promptText','Dark orchestral instrumental. Develop the picture structure, then resolve naturally.')
    events=[]
    expanded=False
    def fail(message): raise RuntimeError(message)
    def evaluate(expression):
        if expression.startswith('({mode:'): return dict(form)
        if 'data-mupu-custom-create' in expression: return changes.get('found',True)
        if '音乐风格' in expression and expression.startswith('!!'): return True
        if 'custom-layout__advanced-trigger' in expression:
            return expanded if "=== 'true'" in expression else ('true' if expanded else 'false')
        if '.model-select-item' in expression and '.length >= 3' in expression: return True
        raise AssertionError('Unexpected evaluation: '+expression)
    def click(selector):
        global expanded
        events.append(selector)
        assert selector in ('[data-mupu-custom-create="true"]','textarea[placeholder="请输入音乐风格"]','.custom-pure-left .el-switch__core','.custom-layout__advanced-trigger')
        if selector=='.custom-layout__advanced-trigger':expanded=True
        if selector=='[data-mupu-custom-create="true"]' and changes.get('switch',True):form['mode']='自定义模式'
        if selector=='.custom-pure-left .el-switch__core' and changes.get('toggle',True):form['pure']='true'
    def wait(predicate,seconds,message):
        result=predicate()
        if not result: raise RuntimeError(message)
        return result
    def cdp(method,**kwargs):
        assert method=='Input.dispatchKeyEvent' and kwargs['modifiers']==2
        assert 'text' not in kwargs
    def type_text(value):
        events.append('type-description')
        form['prompt']=value[:-1] if changes.get('truncate') else value
    env=dict(re=re,prompt=prompt,APP_TIMEOUT=1,eval_js=evaluate,fail=fail,
      wait_until=wait,click_selector=click,cdp=cdp,type_text=type_text)
    exec(compile(module,'<actual-text-route>','exec'),env)
    accepted=True
    try: env['prepare_text_form']()
    except RuntimeError: accepted=False
    assert accepted==(name in ('from-text','already-custom','long-description')),name
    if accepted:
        assert form['mode']=='自定义模式' and form['pure']=='true' and form['prompt']==prompt
        for key,value in [('mode','文生音乐'),('pure','false'),('prompt',prompt[:-1]),('fee','创作（2首/20）'),
          ('createDisabled',True),('source','old-preview.wav'),('operation',['添加伴奏']),('selectedFiles',1)]:
            original=form[key];form[key]=value
            try: env['verify_text_form']();raise AssertionError('Unsafe submission accepted: '+key)
            except RuntimeError: pass
            form[key]=original
    if name in ('actual-field-limit','utf16-field-limit','missing-mode','switch-failed'):assert 'type-description' not in events
    cases.append(dict(name=name,accepted=accepted,events=events))
print(json.dumps(cases,ensure_ascii=True))
`;
  const result = spawnSync(cli.executable, [...cli.args, '-c', program], {
    input: fs.readFileSync(path.join(__dirname, 'suno-browser.py'), 'utf8'), encoding: 'utf8', windowsHide: true, timeout: 15000
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const cases = JSON.parse(result.stdout.trim());
  assert.equal(cases.length, 14);
  assert.equal(cases.filter(c => c.accepted).length, 3);
});

test('structure route follows the visible Custom tab even when the website reorders tabs', () => {
  const vm = require('node:vm');
  const source = fs.readFileSync(path.join(__dirname, 'suno-browser.py'), 'utf8');
  const expression = source.match(/found = eval_js\("""([\s\S]*?)"""\)/)[1];
  for (const labels of [['自定义模式', '图生音乐', '文生音乐'], ['文生音乐', '图生音乐', '自定义模式'], ['文生音乐'], ['自定义模式', '自定义模式']]) {
    const marked = [];
    const tabs = labels.map(text => ({ textContent:text, getBoundingClientRect:()=>({width:100}),
      setAttribute:(key,value)=>marked.push({text,key,value}) }));
    const result = vm.runInNewContext(expression, { document:{ querySelectorAll:selector=>selector==='.model-select-item'?tabs:[] } });
    const valid = labels.filter(text=>text==='自定义模式').length===1;
    assert.equal(result, valid);
    assert.deepEqual(marked.map(item=>item.text), valid?['自定义模式']:[]);
  }
});

test('Custom form reads the style field and detects selected audio without choosing any files', () => {
  const vm = require('node:vm');
  const source = fs.readFileSync(path.join(__dirname, 'suno-browser.py'), 'utf8');
  const expression = source.match(/def text_form_state\(\):[\s\S]*?return eval_js\("""([\s\S]*?)"""\)/)[1];
  for (const [audio, count, operation] of [['', 0, []], ['old-preview.wav', 0, ['添加伴奏']], ['', 1, []]]) {
    const nodes = {
      '.model-select-item.active': {textContent:'自定义模式'},
      'textarea[placeholder="请输入音乐风格"]': {value:'Full English style',maxLength:-1},
      '.custom-pure-left input[role=switch]': {getAttribute:()=> 'true'},
      '.refer-audio-title': {textContent:audio},
      '.create-btn': {textContent:'创作（2首/10）',disabled:false}
    };
    const result = vm.runInNewContext(expression, {document:{querySelector:selector=>nodes[selector],
      querySelectorAll:selector=>selector==='input[type=file]'?[{files:{length:count}}]:operation.map(textContent=>({textContent}))}});
    assert.equal(result.prompt, 'Full English style');
    assert.equal(result.mode, '自定义模式');
    assert.equal(result.source, audio);
    assert.equal(result.selectedFiles, count);
    assert.deepEqual(Array.from(result.operation), operation);
  }
});
