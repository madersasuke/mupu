import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const source=path.join(root,'web/app/components/DesktopUpdates.tsx');

test('desktop update header performs one check and preserves update actions',async t=>{
  const report={passed:false,checkedAt:new Date().toISOString(),sourceSha256:createHash('sha256').update(fs.readFileSync(source)).digest('hex'),checks:[],realUpdateChecks:0,realDownloads:0,realInstalls:0};
  const server=await createServer({root:path.join(root,'web'),configFile:false,resolve:{alias:{'@':path.join(root,'web')}},
    plugins:[react(),{name:'isolated-updates-test',
      resolveId(id){if(id==='/qa-updates-entry.js')return '\0qa-updates-entry.js';},
      load(id){if(id==='\0qa-updates-entry.js')return "import React from 'react';import{createRoot}from'react-dom/client';import DesktopUpdates from '/app/components/DesktopUpdates.tsx';createRoot(document.getElementById('root')).render(React.createElement(DesktopUpdates));";},
      configureServer(vite){vite.middlewares.use(async(req,res,next)=>{if(req.url!=='/')return next();res.setHeader('Content-Type','text/html');res.end(await vite.transformIndexHtml('/', '<!doctype html><html><body><div id="root"></div><script type="module" src="/qa-updates-entry.js"></script></body></html>'));});}
    }],server:{host:'127.0.0.1',port:0},logLevel:'error'});
  await server.listen();
  const origin=server.resolvedUrls.local[0];
  const browser=await chromium.launch({channel:process.env.MUPU_TEST_BROWSER_CHANNEL||'chrome',headless:true});
  const errors=[];
  async function pageFor(phase='idle',options={}){
    const context=await browser.newContext();
    t.after(()=>context.close());
    const page=await context.newPage();
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',route=>route.request().url().startsWith(origin)?route.continue():route.abort());
    await page.addInitScript(({phase,options})=>{
      const initial={phase,version:'1.8.9',configured:true,supported:true,...options.state};
      const calls={checkForUpdates:0,downloadUpdate:0,installUpdate:0};
      const pending={};let listener;
      const bridge={getUpdateState:()=>options.deferInitial?new Promise(resolve=>pending.initial={resolve}):Promise.resolve(initial),
        onUpdateState:next=>{listener=next;return()=>{listener=undefined;};}};
      for(const action of Object.keys(calls))bridge[action]=()=>{calls[action]++;return new Promise((resolve,reject)=>pending[action]={resolve,reject});};
      window.__updateQA={calls,emit:state=>listener({...initial,...state}),finish:(action,state)=>pending[action].resolve({...initial,...state}),fail:action=>pending[action].reject(new Error('QA 连接暂时中断'))};
      if(!options.noBridge)window.mupuDesktop=bridge;
    },{phase,options});
    await page.goto(origin);
    await page.locator('.update-trigger').waitFor();
    if(!options.deferInitial&&!options.noBridge)await page.waitForFunction(()=>document.querySelector('.update-trigger')?.textContent);
    return page;
  }
  const count=(page,action='checkForUpdates')=>page.evaluate(action=>window.__updateQA.calls[action],action);
  const clickHeader=page=>page.locator('.update-trigger').click();
  try{
    await t.test('one header click immediately checks; repeated same-frame clicks are deduplicated',async()=>{
      const page=await pageFor();
      await page.evaluate(()=>{document.querySelector('.update-trigger').click();document.querySelector('.update-trigger').click();});
      await page.getByRole('dialog',{name:'软件更新'}).waitFor();
      assert.equal(await count(page),1);
      assert.match(await page.locator('.desktop-update-status').innerText(),/正在检查更新/);
      assert.equal(await page.getByRole('button',{name:'请稍候…'}).isDisabled(),true);
      await clickHeader(page);assert.equal(await count(page),1);
      await page.evaluate(()=>window.__updateQA.finish('checkForUpdates',{phase:'up-to-date'}));
      await page.getByText('已是最新版本',{exact:true}).waitFor();
      await clickHeader(page);assert.equal(await count(page),2);
      report.checks.push('header starts check immediately; synchronous duplicate suppressed; latest-version recheck supported');
    });
    await t.test('checking event followed by rejected promise remains retryable',async()=>{
      const page=await pageFor();await clickHeader(page);
      await page.evaluate(()=>{window.__updateQA.emit({phase:'checking'});window.__updateQA.fail('checkForUpdates');});
      await page.getByRole('alert').waitFor();
      assert.match(await page.getByRole('alert').innerText(),/连接暂时中断/);
      const retry=page.locator('.desktop-update-actions').getByRole('button',{name:'检查更新'});
      assert.equal(await retry.isEnabled(),true);await retry.click();assert.equal(await count(page),2);
      report.checks.push('failed check clears busy state and panel retry invokes a new check');
    });
    await t.test('available/download/progress/ready/install behavior remains explicit and deduplicated',async()=>{
      const page=await pageFor('available',{state:{availableVersion:'1.9.0'}});
      await page.getByRole('button',{name:'发现更新',exact:true}).waitFor();await clickHeader(page);
      assert.equal(await count(page),0);assert.equal(await count(page,'downloadUpdate'),0);
      await page.evaluate(()=>{const b=document.querySelector('.desktop-update-actions button');b.click();b.click();});
      assert.equal(await count(page,'downloadUpdate'),1);
      await page.evaluate(()=>window.__updateQA.emit({phase:'downloading',progress:27}));
      await page.getByRole('progressbar',{name:'更新下载进度'}).waitFor();
      assert.equal(await page.getByRole('progressbar').getAttribute('value'),'27');
      await clickHeader(page);assert.equal(await count(page),0);
      await page.evaluate(()=>window.__updateQA.finish('downloadUpdate',{phase:'ready'}));
      await page.getByRole('button',{name:'重启并安装',exact:true}).waitFor();await clickHeader(page);
      assert.equal(await count(page,'installUpdate'),0);
      await page.evaluate(()=>{const b=document.querySelector('.desktop-update-actions button');b.click();b.click();});
      assert.equal(await count(page,'installUpdate'),1);
      report.checks.push('discovered update preserved; downloads and installation require their explicit action; progress and deduplication retained');
    });
    await t.test('existing background check or download only opens its current progress',async()=>{
      for(const phase of ['checking','downloading']){
        const page=await pageFor(phase,{state:{progress:42}});await clickHeader(page);
        assert.equal(await count(page),0);await page.getByRole('dialog',{name:'软件更新'}).waitFor();
      }
      report.checks.push('background checking/downloading do not start competing operations');
    });
    await t.test('late initial-state read cannot overwrite a header-triggered result',async()=>{
      const page=await pageFor('idle',{deferInitial:true});await clickHeader(page);
      await page.evaluate(()=>window.__updateQA.finish('checkForUpdates',{phase:'available',availableVersion:'1.9.0'}));
      await page.getByRole('button',{name:'下载更新',exact:true}).waitFor();
      await page.evaluate(()=>window.__updateQA.finish('initial',{phase:'idle'}));
      assert.equal(await page.getByRole('button',{name:'下载更新',exact:true}).isVisible(),true);
      report.checks.push('late startup status cannot overwrite new check result');
    });
    await t.test('unsupported/unconfigured/browser preview does not invoke update actions',async()=>{
      for(const options of [{state:{configured:false}},{state:{supported:false}},{noBridge:true}]){
        const page=await pageFor('idle',options);await clickHeader(page);
        assert.equal(await count(page),0);await page.getByRole('dialog',{name:'软件更新'}).waitFor();
      }
      report.checks.push('unavailable update bridge and unsupported configurations remain read-only');
    });
    assert.deepEqual(errors,[]);report.passed=true;
  }finally{
    const destination=path.join(root,'qa-output/updates-one-click-20261024');fs.mkdirSync(destination,{recursive:true});fs.writeFileSync(path.join(destination,'report.json'),JSON.stringify(report,null,2));
    await browser.close();await server.close();
  }
});
