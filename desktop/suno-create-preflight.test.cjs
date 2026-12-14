'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { testPythonCommand } = require('./test-python.cjs');

test('both Suno routes accept the live credit label and retain price, source and instrumental checks', () => {
  const cli = testPythonCommand();
  const program = String.raw`
import ast, json, re, sys
from pathlib import Path
sources = json.loads(sys.stdin.read())
labels = [('创作（2首/\n10）', True), ('创作（2首/10积分）', True),
          ('创作（2首/20）', False), ('创作（1首/10）', False),
          ('创作（2首/100）', False), ('创作（2首/10）另收20积分', False), ('', False)]
results = []
for filename, source in sources.items():
    tree = ast.parse(source)
    functions = {n.name:n for n in tree.body if isinstance(n, ast.FunctionDef)}
    helpers = [functions[n] for n in ('valid_creation_fee',) if n in functions]
    for label, expected in labels:
        form = dict(mode='自定义模式', operation=['添加伴奏'], source='draft-song.wav',
          sourceDuration='00:00 / 00:20', whole='将对整首歌曲执行“添加伴奏”操作',
          pure='true', title='Frozen title', prompt='Frozen style', durationVisible=False,
          fee=label, createDisabled=False)
        writes=[]
        def fail(message): raise RuntimeError(message)
        def fill(selector, value):
            form['title' if selector.startswith('input') else 'prompt'] = value
        def click(selector): form['pure'] = 'false' if form['pure']=='true' else 'true'
        env=dict(re=re, fail=fail, create_label=label, draft_path=Path('draft-song.wav'),
          song_title='Frozen title', prompt='Frozen style', target_seconds=21,
          form_state=lambda:dict(form), source_duration_ok=lambda value:value=='00:00 / 00:20',
          close_upload_metadata=lambda:False,configure_arrangement_controls=lambda:{'verified':True},
          fill_selector=fill, click_selector=click, set_duration=lambda value:writes.append(value),
          report=lambda *a,**kw:None)
        if filename.endswith('arrange.py'):
            module=ast.Module(body=helpers+[functions['ready_arrangement_form']], type_ignores=[])
            exec(compile(module, '<actual-arrangement-preflight>', 'exec'), env)
            action=lambda:env['ready_arrangement_form']()
        else:
            gate=next(n for n in ast.walk(tree) if isinstance(n,ast.If)
              and any(isinstance(x,ast.Constant) and x.value=='Suno 生成按钮费用或状态与预期不一致；没有点击生成。' for x in ast.walk(n))
              and not any(isinstance(x,ast.Try) for x in ast.walk(n)))
            module=ast.Module(body=helpers+[gate], type_ignores=[])
            action=lambda:exec(compile(module,'<actual-text-preflight>','exec'),env)
        accepted=True
        try: action()
        except RuntimeError: accepted=False
        assert accepted == expected, (filename,label,accepted,expected)
        results.append(dict(filename=filename,label=label,accepted=accepted))
        if filename.endswith('arrange.py') and expected:
            assert writes == [21] and form['pure']=='true'
            for key,value in [('source','other.wav'),('createDisabled',True),('durationVisible',True),('whole','unrelated')]:
                previous=form[key]; form[key]=value
                try: action(); raise AssertionError('Unsafe form accepted: '+key)
                except RuntimeError: pass
                form[key]=previous
print(json.dumps(results,ensure_ascii=True))
`;
  const sources = Object.fromEntries(['suno-browser.py', 'suno-browser-arrange.py'].map(name => [name, fs.readFileSync(path.join(__dirname, name), 'utf8')]));
  const result = spawnSync(cli.executable, [...cli.args, '-c', program], {
    input: JSON.stringify(sources), encoding: 'utf8', windowsHide: true, timeout: 15000
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(JSON.parse(result.stdout).length, 14);
});
