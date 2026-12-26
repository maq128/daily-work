export interface DesktopConfig {
  profile: string;
  dwsBin: string;
  timeoutSec: number;
  configFile: string;
}

export interface DesktopConfigResult {
  ok: boolean;
  config?: DesktopConfig;
  error?: string;
}

declare global {
  interface Window {
    dailyWorkDesktop?: {
      isDesktop: boolean;
      openMessage: (openMessageId: string) => Promise<boolean>;
      getConfig: () => Promise<DesktopConfigResult>;
      saveConfig: (config: Pick<DesktopConfig, 'profile' | 'dwsBin' | 'timeoutSec'>) => Promise<DesktopConfigResult>;
      onOpenConfig: (callback: () => void) => void;
    };
  }
}
