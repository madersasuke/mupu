'use strict';
// These tests use only Python's standard library; BrowserUse and packaged app runtimes are unnecessary.
const {spawnSync}=require('node:child_process');
let cached;
function testPythonCommand({env=process.env}={}) {
  const cacheKey=JSON.stringify([env.MUPU_TEST_PYTHON,env.PATH||env.Path]);
  if(cached?.key===cacheKey)return {executable:cached.executable,args:[...cached.args]};
  const explicit=env.MUPU_TEST_PYTHON;
  const candidates=explicit ? [[explicit,[]]] : [
    ...(process.platform==='win32'?[['py',['-3.12']]]:[]),
    ['python3.12',[]],['python3',[]],['python',[]],
    ...(process.platform==='win32'?[['py',['-3']]]:[]),
  ];
  for(const [executable,prefix] of candidates){
    const args=[...prefix,'-I','-B','-X','utf8'];
    const result=spawnSync(executable,[...args,'-c','import json,sys;print(json.dumps(list(sys.version_info[:2])))'],{env,encoding:'utf8',windowsHide:true,timeout:5000});
    if(result.error||result.status!==0)continue;
    let version;try{version=JSON.parse(result.stdout.trim());}catch{continue;}
    if(version[0]!==3||version[1]<12)continue;
    cached={key:cacheKey,executable,args};return {executable,args:[...args]};
  }
  throw Error('Python 3.12+ is required for these tests. Install it on PATH or set MUPU_TEST_PYTHON to its executable.');
}
module.exports={testPythonCommand};
