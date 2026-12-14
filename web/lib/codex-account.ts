import type { MupuDesktopBridge } from './desktop-updates';

export type CodexAccountState = {
  status: 'checking' | 'signed-out' | 'signing-in' | 'signed-in' | 'error' | 'unavailable';
  message: string;
  needsLogin: boolean;
  canReopenLogin: boolean;
};

export type CodexAccountBridge = Required<Pick<MupuDesktopBridge, 'getCodexAccountState' | 'checkCodexAccount' | 'loginCodex' | 'cancelCodexLogin' | 'onCodexAccountState'>> & Pick<MupuDesktopBridge, 'reopenCodexLogin'>;

export function codexAccountBridge(): CodexAccountBridge | undefined {
  const bridge = typeof window !== 'undefined' ? window.mupuDesktop : undefined;
  if (!bridge || !['getCodexAccountState', 'checkCodexAccount', 'loginCodex', 'cancelCodexLogin', 'onCodexAccountState'].every(key => typeof bridge[key as keyof MupuDesktopBridge] === 'function')) return undefined;
  return bridge as CodexAccountBridge;
}
