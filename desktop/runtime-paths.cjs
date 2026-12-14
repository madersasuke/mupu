'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync, execFile } = require('node:child_process');

function bundledRuntimeRoot({ resourcesPath = process.resourcesPath, projectRoot = path.resolve(__dirname, '..') } = {}) {
  const roots = [resourcesPath && path.join(resourcesPath, 'runtime'), path.join(projectRoot, 'build', 'runtime')].filter(Boolean);
  return roots.find(directory => fs.existsSync(path.join(directory, 'manifest.json'))) || null;
}

function browserUseCommand(options = {}) {
  const env = options.env || process.env;
  if (env.MUPU_BROWSER_USE_EXE) {
    if (!fs.existsSync(env.MUPU_BROWSER_USE_EXE)) throw new Error('设置的 Browser Use CLI 路径不存在。');
    return { executable: env.MUPU_BROWSER_USE_EXE, args: [], bundled: false };
  }
  const runtime = bundledRuntimeRoot(options);
  if (runtime) {
    const executable = path.join(runtime, 'python', 'python.exe');
    if (!fs.existsSync(executable) || !fs.existsSync(path.join(runtime, 'python', 'python312._pth'))
      || !fs.existsSync(path.join(runtime, 'python', 'Lib', 'site-packages', 'browser_use', '__main__.py'))) {
      throw new Error('幕谱内置浏览运行时文件缺失，请检查更新或重新安装完整版本。');
    }
    // -I ignores PYTHONUTF8/PYTHONIOENCODING. Force UTF-8 with a command-line
    // option so Windows never decodes piped Chinese selectors as GBK.
    return { executable, args: ['-I', '-B', '-X', 'utf8', '-m', 'browser_use'], bundled: true };
  }
  const found = spawnSync('where.exe', ['browser-use.exe'], { windowsHide: true, encoding: 'utf8' });
  const first = found.status === 0 ? found.stdout.split(/\r?\n/).find(Boolean) : null;
  if (first && fs.existsSync(first)) return { executable: first, args: [], bundled: false };
  throw new Error('幕谱内置浏览运行时缺失，请安装完整版本。开发环境可设置 MUPU_BROWSER_USE_EXE。');
}

function sunoRuntimeEnvironment({ env = process.env, browserEndpoint, userDataDir } = {}) {
  const result = { ...env };
  for (const key of ['GEMINI_API_KEY', 'ELEVENLABS_API_KEY', 'OPENAI_API_KEY', 'BROWSER_USE_API_KEY',
    'BU_AUTOSPAWN', 'BU_BROWSER_ID', 'BU_CDP_WS', 'PYTHONHOME', 'PYTHONPATH']) delete result[key];
  if (browserEndpoint) {
    const url = new URL(browserEndpoint);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || (url.pathname && url.pathname !== '/') || url.search || url.hash || url.username || url.password) {
      throw new Error('Suno 内置浏览器端点必须是本机回环 HTTP 地址。');
    }
    if (!userDataDir || !path.isAbsolute(userDataDir)) throw new Error('Suno 浏览器数据目录无效。');
    result.BU_CDP_URL = url.origin;
    result.MUPU_EMBEDDED_SUNO_BROWSER = '1';
    result.BH_HOME = path.join(userDataDir, 'suno-browser-harness');
    result.BH_CONFIG_DIR = result.BH_HOME;
    result.BH_RUNTIME_DIR = path.join(result.BH_HOME, 'runtime', url.port);
    result.BH_TMP_DIR = path.join(result.BH_HOME, 'tmp', url.port);
    result.BH_RUNTIME_DIR_SHARED = '0';
    result.BH_TMP_DIR_SHARED = '0';
    result.BH_AGENT_WORKSPACE = path.join(result.BH_HOME, 'workspace');
    // An isolated directory already gives this app its own daemon. The default
    // name reuses Electron's existing BrowserWindow; named Chrome daemons try
    // Target.createTarget, which Electron does not implement.
    result.BU_NAME = 'default';
  }
  result.BH_TELEMETRY = '0';
  result.BROWSER_HARNESS_TELEMETRY = '0';
  result.ANONYMIZED_TELEMETRY = 'false';
  result.BH_UPDATE_CHECK = '0';
  result.BH_TAB_MARKER = '0';
  result.PYTHONIOENCODING = 'utf-8';
  result.PYTHONUTF8 = '1';
  return result;
}

const SUNO_AUTH_SCRIPT = String.raw`
def click_at_xy(x, y, button='left', clicks=1):
    # Hidden Electron targets can drop native pointer events. The caller has
    # already checked selector identity, visibility and hit-test coordinates.
    # Activate exactly once in the page; never retry a possibly paid click.
    if button != 'left' or clicks != 1:
        raise RuntimeError('Unsupported background Suno click')
    _expression = r"""((x,y) => {
      let e = document.elementFromPoint(x,y);
      while (e && typeof e.click !== 'function') e = e.parentElement;
      if (!e || !e.isConnected || e.closest('[disabled],[aria-disabled="true"]')) return false;
      e.focus({preventScroll:true});
      e.click();
      return true;
    })(%s,%s)""" % (_mupu_json.dumps(x), _mupu_json.dumps(y))
    _result = cdp('Runtime.evaluate', expression=_expression, returnByValue=True, userGesture=True)
    if _result.get('exceptionDetails') or _result.get('result', {}).get('value') is not True:
        raise RuntimeError('Suno background control is unavailable; click was not issued')

def _mupu_wait_for_auth():
    # Read only visible authentication controls. Upload choices are routine
    # automation and must never request a foreground window.
    _check = r"""(() => {
      const visible = e => { const r=e.getBoundingClientRect(), s=getComputedStyle(e);
        return r.width>0 && r.height>0 && s.visibility!=='hidden' && s.display!=='none'; };
      if ([...document.querySelectorAll('iframe[src*="captcha"],iframe[src*="challenge"],.geetest_panel,.tcaptcha-transform')].some(visible)) return 'verification';
      const dialogs=[...document.querySelectorAll('[role="dialog"],.el-dialog,.login-modal,.login-dialog')].filter(visible);
      if (dialogs.some(e => /滑动.*验证|完成.*验证|安全验证|人机验证/.test(e.innerText))) return 'verification';
      if (dialogs.some(e => /登录|注册|扫码/.test(e.innerText) &&
          (e.querySelector('input[type="password"],input[type="tel"],input[placeholder*="手机号"],input[placeholder*="验证码"],canvas,img') || /登录|扫码登录/.test(e.innerText)))) return 'login';
      if ([...document.querySelectorAll('button,[role="button"],.login-btn,.login-button')].some(e=>visible(e) && /^(登录|登录\/注册|登录注册|立即登录)$/.test(e.innerText.trim()))) return 'login';
      return null;
    })()"""
    _reason = js(_check)
    if not _reason:
        return
    report('interaction_required', '请在 Suno 窗口完成登录或验证，完成后将自动继续生成。',
           interactionRequired=True)
    _deadline = _mupu_time.monotonic() + 300
    while _mupu_time.monotonic() < _deadline:
        _mupu_time.sleep(1)
        if not js(_check):
            report('interaction_resolved', 'Suno 登录或验证已完成，正在后台继续。',
                   interactionRequired=False)
            return
    raise RuntimeError('Suno 登录或验证等待超时，尚未执行下一步操作。')

`;

function embeddedSunoScript(script, enabled) {
  if (!enabled) return script;
  // Electron exposes existing BrowserWindows as CDP targets, but Chromium's
  // Target.createTarget is not implemented by Electron. A normal window.open
  // creates a sandboxed child through our fixed setWindowOpenHandler instead.
  return `import json as _mupu_json\nimport time as _mupu_time\n\ndef new_tab(url="about:blank"):\n    if url != "https://www.suno.cn/home/#/create?model=suno":\n        raise RuntimeError("Embedded Suno browser only opens the fixed Suno creation URL")\n    _before = {t.get("targetId") for t in list_tabs()}\n    cdp("Runtime.evaluate", expression="window.open(" + _mupu_json.dumps(url) + ", '_blank'); undefined", userGesture=True)\n    _deadline = _mupu_time.monotonic() + 10\n    while _mupu_time.monotonic() < _deadline:\n        _created = [t for t in list_tabs() if t.get("targetId") not in _before and t.get("url", "").startswith("https://www.suno.cn/")]\n        if len(_created) == 1:\n            _target = _created[0]["targetId"]\n            switch_tab(_target)\n            return _target\n        if len(_created) > 1:\n            raise RuntimeError("Multiple Suno windows opened; task identity is uncertain")\n        _mupu_time.sleep(0.1)\n    raise RuntimeError("Embedded Suno task window did not open")\n\n` + SUNO_AUTH_SCRIPT + script;
}

function stopSunoRuntime(options = {}) {
  if (!options.browserEndpoint) return Promise.resolve();
  const command = browserUseCommand(options);
  const environment = sunoRuntimeEnvironment(options);
  const args = [...command.args, '--reload'];
  return new Promise((resolve, reject) => {
    execFile(command.executable, args, { env: environment, windowsHide: true, timeout: 15000,
      maxBuffer: 16384 }, error => error ? reject(new Error('Suno 浏览器辅助进程退出未确认。')) : resolve());
  });
}

module.exports = { bundledRuntimeRoot, browserUseCommand, sunoRuntimeEnvironment, embeddedSunoScript, stopSunoRuntime };
