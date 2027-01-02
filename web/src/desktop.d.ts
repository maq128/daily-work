export type DesktopTheme = 'light' | 'dark' | 'system';
export type ResolvedDesktopTheme = 'light' | 'dark';

export interface DesktopConfig {
  providerId: string;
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
  providerId: string;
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
      openSource: (providerId: string, externalId: string, containerId?: string, handoffUrl?: string) => Promise<DesktopHandoffResult>;
      getProviderConfig: (providerId: string) => Promise<DesktopConfigResult>;
      saveProviderConfig: (providerId: string, config: Pick<DesktopConfig, 'profile' | 'timeoutSec' | 'theme'>) => Promise<DesktopConfigResult>;
      retryProviderRuntime: (providerId: string) => Promise<DesktopConfigResult>;
      pickDwFile: () => Promise<DesktopFileResult>;
      saveDwFile: (fileName: string, data: Uint8Array) => Promise<DesktopFileResult>;
      getTheme: () => Promise<DesktopThemeResult>;
      onAction: (callback: (action: DesktopAction) => void) => void;
      onProviderStatus: (callback: (status: DesktopDwsStatus) => void) => void;
      onThemeChanged: (callback: (state: DesktopThemeState) => void) => void;
    };
  }
}
