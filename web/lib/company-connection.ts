import type { MupuDesktopBridge } from './desktop-updates';

export type CompanyServiceStatus = 'idle' | 'checking' | 'connected' | 'not-configured' | 'auth-failed' | 'timeout' | 'unreachable' | 'service-error' | 'model-not-ready';
export type CompanyServiceConnection = { status: CompanyServiceStatus; message: string };
export type CompanyConnectionState = {
  status: 'idle' | 'checking' | 'connected' | 'partial' | 'unavailable' | 'not-configured';
  checking: boolean;
  checkedAt: string | null;
  nextCheckAt: string | null;
  yue: CompanyServiceConnection;
  updates: CompanyServiceConnection;
  message: string;
};

export type CompanyConnectionBridge = Required<Pick<MupuDesktopBridge, 'getCompanyConnectionState' | 'checkCompanyConnection' | 'onCompanyConnectionState'>>;

export function companyConnectionBridge(): CompanyConnectionBridge | undefined {
  const bridge = typeof window !== 'undefined' ? window.mupuDesktop : undefined;
  if (!bridge || !['getCompanyConnectionState', 'checkCompanyConnection', 'onCompanyConnectionState'].every(key => typeof bridge[key as keyof MupuDesktopBridge] === 'function')) return undefined;
  return bridge as CompanyConnectionBridge;
}

export function companyConnectionLabel(state: CompanyConnectionState | null): string {
  if (!state) return '正在检查服务';
  if (state.status === 'not-configured') return '服务尚未配置';
  if (state.status === 'connected') return '模型服务已连接';
  if (state.checking && !state.checkedAt) return '正在检查服务';
  if ([state.yue.status, state.updates.status].some(status => ['auth-failed', 'not-configured', 'service-error', 'model-not-ready'].includes(status))) return '服务需处理';
  return '待恢复连接';
}

export function companyServiceLabel(service: CompanyServiceConnection): string {
  const labels: Record<CompanyServiceStatus, string> = {
    idle: '等待检测', checking: '正在连接', connected: '已连接', 'not-configured': '待配置',
    'auth-failed': '认证失败', timeout: '连接超时', unreachable: '暂不可达', 'service-error': '服务异常', 'model-not-ready': '模型未就绪',
  };
  return labels[service.status];
}
