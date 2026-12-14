import type { CompanyConnectionState } from './company-connection';
import type { CodexAccountState } from './codex-account';

export type DesktopUpdatePhase = 'unconfigured' | 'unsupported' | 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'up-to-date' | 'error';

export type DesktopUpdateState = {
  phase: DesktopUpdatePhase;
  version: string;
  availableVersion?: string;
  progress?: number;
  message?: string;
  configured: boolean;
  supported?: boolean;
};

export type MupuDesktopBridge = {
  getUpdateState: () => Promise<DesktopUpdateState>;
  checkForUpdates: () => Promise<DesktopUpdateState>;
  downloadUpdate: () => Promise<DesktopUpdateState>;
  installUpdate: () => Promise<DesktopUpdateState>;
  onUpdateState: (listener: (state: DesktopUpdateState) => void) => () => void;
  openSunoLogin?: () => Promise<{ opened: boolean; status?: string; message?: string; authorizationUrl?: string }>;
  onSunoAuthorization?: (listener: (state: { url: string }) => void) => () => void;
  getCompanyConnectionState?: () => Promise<CompanyConnectionState>;
  checkCompanyConnection?: () => Promise<CompanyConnectionState>;
  onCompanyConnectionState?: (listener: (state: CompanyConnectionState) => void) => () => void;
  getCodexAccountState?: () => Promise<CodexAccountState>;
  checkCodexAccount?: () => Promise<CodexAccountState>;
  loginCodex?: () => Promise<CodexAccountState>;
  reopenCodexLogin?: () => Promise<CodexAccountState>;
  cancelCodexLogin?: () => Promise<CodexAccountState>;
  onCodexAccountState?: (listener: (state: CodexAccountState) => void) => () => void;
};

declare global {
  interface Window { mupuDesktop?: MupuDesktopBridge }
}

export function desktopUpdateBridge(): MupuDesktopBridge | undefined {
  const bridge = window.mupuDesktop;
  if (!bridge || !['getUpdateState','checkForUpdates','downloadUpdate','installUpdate','onUpdateState'].every(key=>typeof bridge[key as keyof MupuDesktopBridge]==='function')) return undefined;
  return bridge;
}
