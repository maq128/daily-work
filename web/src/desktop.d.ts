export type DesktopTheme = 'light' | 'dark' | 'system';
export type ResolvedDesktopTheme = 'light' | 'dark';

export interface DesktopConfig {
  profile: string;
  timeoutSec: number;
  theme: DesktopTheme;
  configFile: string;
}

export interface DesktopThemeState {
  theme: DesktopTheme;
  resolvedTheme: ResolvedDesktopTheme;
}

export interface DesktopThemeResult extends Partial<DesktopThemeState> {
  ok: boolean;
  error?: string;
}

export type DesktopAction = 'export' | 'import' | 'config';

export interface DesktopDwsStatus {
  status: 'ready' | 'installing' | 'error';
  source: 'system' | 'managed';
  location: string;
  version: string | null;
  error: string | null;
}

export interface DesktopConfigResult {
  ok: boolean;
  config?: DesktopConfig;
  dws?: DesktopDwsStatus;
  error?: string;
}

export interface DesktopFileResult {
  ok: boolean;
  canceled?: boolean;
  fileName?: string;
  filePath?: string;
  data?: Uint8Array;
  error?: string;
}

export type DesktopHandoffReason = 'DINGTALK_NOT_INSTALLED' | 'HANDOFF_FAILED';

export interface DesktopHandoffResult {
  ok: boolean;
  reason?: DesktopHandoffReason;
}

declare global {
  interface Window {
    dailyWorkDesktop?: {
      isDesktop: boolean;
      openMessage: (openMessageId: string, openConversationId?: string) => Promise<DesktopHandoffResult>;
      getConfig: () => Promise<DesktopConfigResult>;
      saveConfig: (config: Pick<DesktopConfig, 'profile' | 'timeoutSec' | 'theme'>) => Promise<DesktopConfigResult>;
      retryDwsInstall: () => Promise<DesktopConfigResult>;
      pickDwFile: () => Promise<DesktopFileResult>;
      saveDwFile: (fileName: string, data: Uint8Array) => Promise<DesktopFileResult>;
      getTheme: () => Promise<DesktopThemeResult>;
      onAction: (callback: (action: DesktopAction) => void) => void;
      onDwsStatus: (callback: (status: DesktopDwsStatus) => void) => void;
      onThemeChanged: (callback: (state: DesktopThemeState) => void) => void;
    };
  }
}
