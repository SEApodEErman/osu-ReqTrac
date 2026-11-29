export {};

declare global {
  const __APP_VERSION__: string;
  type DesktopOptions = { closeToTray: boolean; deadlineReminders: boolean; notificationsSupported: boolean };

  interface Window {
    electronAPI?: {
      isElectron: true;
      platform: string;
      openExternal(url: string): Promise<void>;
      projectFolder: {
        status(id: number): Promise<boolean>;
        pick(id: number): Promise<boolean>;
        clear(id: number): Promise<void>;
        open(id: number): Promise<void>;
      };
      desktopOptions: {
        get(): Promise<DesktopOptions>;
        set(key: 'closeToTray' | 'deadlineReminders', value: boolean): Promise<DesktopOptions>;
      };
      readClipboardText(): Promise<string>;
      installUpdate(): Promise<void>;
      onUpdateDownloaded(callback: (update: { version: string }) => void): () => void;
      windowControls: {
        minimize(): Promise<void>;
        toggleMaximize(): Promise<boolean>;
        isMaximized(): Promise<boolean>;
        onMaximizedChange(callback: (maximized: boolean) => void): () => void;
        close(): Promise<void>;
        flashFrame(): Promise<boolean>;
      };
    };
  }
}
