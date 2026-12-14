'use strict';

const { validateCredentials } = require('./yue-auth.cjs');
const JSON_LIMIT = 10_000_000;
const ERROR_STATUS = Symbol('company connection status');
const NETWORK_MESSAGE = '请检查配置的服务地址和网络连接，并确认服务已启动。';

function failure(status) {
  const error = new Error('服务检查未通过。');
  error[ERROR_STATUS] = status;
  return error;
}

function modelReady(info) {
  const required = ['CheckpointLoaderSimple', 'YuE2GenerateMusic', 'EmptyYuE2LatentAudio', 'ConditioningZeroOut',
    'CFGGuider', 'RandomNoise', 'KSamplerSelect', 'BasicScheduler', 'SamplerCustomAdvanced', 'VAEDecodeAudio', 'SaveAudio', 'MupuYuE2Audit'];
  if (!info || typeof info !== 'object' || Array.isArray(info) || required.some(name => !info[name])) return false;
  const checkpoints = info.CheckpointLoaderSimple?.input?.required?.ckpt_name?.[0];
  if (!Array.isArray(checkpoints) || !checkpoints.includes('yue2_3b_bf16.safetensors')) return false;
  const expected = {
    YuE2GenerateMusic: ['clip', 'style', 'lyrics', 'abc', 'seed', 'mode', 'max_duration', 'temperature', 'top_p', 'top_k', 'repetition_penalty', 'cfg_scale'],
    EmptyYuE2LatentAudio: ['seconds', 'batch_size'],
    MupuYuE2Audit: ['conditioning', 'seconds', 'job_id', 'abc_sha256'],
  };
  return Object.entries(expected).every(([name, fields]) => fields.every(field =>
    Object.hasOwn(info[name]?.input?.required || {}, field) || Object.hasOwn(info[name]?.input?.optional || {}, field)));
}

function serviceState(status, service) {
  const name = service === 'yue' ? 'YuE2 服务' : '更新服务';
  const messages = {
    idle: '配置后可连接。', checking: `正在检查${name}。`, connected: `${name}已连接。`,
    'not-configured': `${name}尚未配置，请设置用户服务地址和必要凭据。`,
    'auth-failed': `${name}认证失败，请联系维护者更新服务连接配置。`,
    timeout: `${name}连接超时。${NETWORK_MESSAGE}`,
    unreachable: `暂时无法连接${name}。${NETWORK_MESSAGE}`,
    'service-error': `${name}暂不可用，请稍后重试或联系维护者。`,
    'model-not-ready': 'YuE2 已响应，但模型或必需节点尚未就绪，请联系维护者。',
  };
  return { status, message: messages[status] };
}

function createCompanyConnection(options = {}) {
  if (typeof options.getCredentials !== 'function') throw new TypeError('服务连接配置读取器不可用。');
  const env = options.env || process.env;
  let updateEndpoint;
  const healthUrl = options.updateHealthUrl ?? env.MUPU_UPDATE_HEALTH_URL;
  if (healthUrl !== undefined) {
    try {
      if (typeof healthUrl !== 'string' || !healthUrl || /[\s\x00-\x1f\x7f]/.test(healthUrl)) throw new Error();
      const url = new URL(healthUrl);
      if (!['http:','https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error();
      updateEndpoint = url.href;
    } catch { /* Invalid explicit configuration stays disconnected and never leaks URL contents. */ }
  }
  const fetchImpl = options.fetch || globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new TypeError('服务连接检查器不可用。');
  const timeoutMs = options.timeoutMs ?? 8_000;
  const intervalMs = options.intervalMs ?? 30_000;
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000
    || !Number.isFinite(intervalMs) || intervalMs < 1 || intervalMs > 3_600_000) throw new TypeError('服务连接检查间隔无效。');
  const listeners = new Set();
  const controllers = new Set();
  let disposed = false;
  let started = false;
  let retryTimer;
  let inFlight;
  let state = { status: 'idle', checking: false, checkedAt: null, nextCheckAt: null,
    yue: serviceState('idle', 'yue'), updates: serviceState('idle', 'updates'), message: '服务尚未配置时不会发起网络请求。' };

  const getState = () => ({ ...state, yue: { ...state.yue }, updates: { ...state.updates } });
  function publish(next) {
    if (disposed) return;
    state = next;
    for (const listener of listeners) { try { listener(getState()); } catch { /* A view cannot stop background retries. */ } }
  }

  async function boundedJson(response, signal) {
    const declared = response.headers?.get?.('content-length');
    if (declared && (!/^\d+$/.test(declared) || Number(declared) > JSON_LIMIT)) throw failure('service-error');
    if (!response.body || typeof response.body[Symbol.asyncIterator] !== 'function') throw failure('service-error');
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      if (signal.aborted) throw failure('timeout');
      const buffer = Buffer.from(chunk);
      size += buffer.length;
      if (size > JSON_LIMIT) throw failure('service-error');
      chunks.push(buffer);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw failure('service-error'); }
  }

  async function requestJson(endpoint, headers, signal) {
    const response = await fetchImpl(endpoint, { method: 'GET', redirect: 'manual', credentials: 'omit',
      cache: 'no-store', referrerPolicy: 'no-referrer', signal, headers });
    if (signal.aborted) throw failure('timeout');
    if (!response || response.redirected || (response.url && response.url !== endpoint)
      || !Number.isInteger(response.status) || response.status < 200 || response.status >= 300) {
      if (response?.body?.cancel) await response.body.cancel().catch(() => {});
      throw failure(response?.status === 401 || response?.status === 403 ? 'auth-failed' : 'service-error');
    }
    return boundedJson(response, signal);
  }

  async function probe(service, operation) {
    const controller = new AbortController();
    controllers.add(controller);
    let timer;
    let onAbort;
    const cancellation = new Promise((resolve, reject) => {
      onAbort = () => reject(failure('timeout'));
      controller.signal.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(() => controller.abort(), timeoutMs);
    });
    try {
      // The deadline covers credential loading, the request, and streaming JSON.
      const result = await Promise.race([operation(controller.signal), cancellation]);
      return serviceState(result, service);
    } catch (error) {
      return serviceState(error?.[ERROR_STATUS] || (controller.signal.aborted ? 'timeout' : 'unreachable'), service);
    } finally {
      clearTimeout(timer);
      controller.abort();
      controller.signal.removeEventListener('abort', onAbort);
      controllers.delete(controller);
    }
  }

  async function checkServices() {
    if (disposed) return getState();
    publish({ ...state, status: state.checkedAt ? state.status : 'checking', checking: true, nextCheckAt: null,
      yue: state.yue.status === 'idle' ? serviceState('checking', 'yue') : state.yue,
      updates: state.updates.status === 'idle' ? serviceState('checking', 'updates') : state.updates,
      message: '正在检查已配置的服务。' });
    if (disposed) return getState();
    const [yue, updates] = await Promise.all([
      probe('yue', async signal => {
        let credentials;
        try {
          const value = await options.getCredentials();
          if (signal.aborted) throw failure('timeout');
          credentials = validateCredentials({ url: value?.url, api_key: value?.apiKey }, env);
        } catch (error) { if (signal.aborted) throw failure('timeout'); return 'not-configured'; }
        const info = await requestJson(`${credentials.url}/object_info`, { Authorization: `Bearer ${credentials.apiKey}`, Accept: 'application/json' }, signal);
        return modelReady(info) ? 'connected' : 'model-not-ready';
      }),
      probe('updates', async signal => {
        if (!updateEndpoint) return 'not-configured';
        const health = await requestJson(updateEndpoint, { Accept: 'application/json' }, signal);
        return health?.status === 'ok' && health.service === 'mupu-update-server' && health.feed === '/updates/'
          && health.manifestReady === true ? 'connected' : 'service-error';
      }),
    ]);
    if (disposed) return getState();
    const configured = [yue, updates].filter(service => service.status !== 'not-configured');
    const both = configured.length > 0 && configured.every(service => service.status === 'connected');
    const any = yue.status === 'connected' || updates.status === 'connected';
    const status = both ? 'connected' : any ? 'partial' : yue.status === 'not-configured' ? 'not-configured' : 'unavailable';
    publish({ status, checking: false, checkedAt: new Date().toISOString(), nextCheckAt: null, yue, updates,
      message: both ? '已连接用户配置的服务。' : any ? '部分已配置服务已连接，后台会自动重试。'
        : yue.status === 'not-configured' ? yue.message : `暂时无法连接已配置服务，后台会自动重试。${NETWORK_MESSAGE}` });
    return getState();
  }

  function check() {
    if (disposed) return Promise.resolve(getState());
    if (inFlight) return inFlight;
    clearTimeout(retryTimer);
    inFlight = Promise.resolve().then(checkServices).finally(() => {
      inFlight = undefined;
      if (!disposed && started && [state.yue, state.updates].some(service => service.status !== 'not-configured')) {
        retryTimer = setTimeout(() => { void check(); }, intervalMs);
        retryTimer.unref?.();
        publish({ ...state, nextCheckAt: new Date(Date.now() + intervalMs).toISOString() });
      }
    }).then(() => getState());
    return inFlight;
  }

  return {
    getState, check,
    subscribe(listener) {
      if (typeof listener !== 'function') throw new TypeError('公司连接订阅器无效。');
      if (!disposed) listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start() { if (!disposed && !started) { started = true; void check(); } },
    dispose() {
      if (disposed) return;
      disposed = true;
      clearTimeout(retryTimer);
      for (const controller of controllers) controller.abort();
      listeners.clear();
      state = { ...state, checking: false, nextCheckAt: null };
    },
  };
}

module.exports = { createCompanyConnection };
