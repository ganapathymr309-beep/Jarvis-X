export {};

declare global {
  interface Window {
    jarvisDesktop?: {
      isDesktop: true;
      apiBase: string;
      openApp: (applicationId: string) => Promise<{ succeeded: boolean; message: string }>;
      closeApp: (applicationId: string) => Promise<{ succeeded: boolean; message: string }>;
      listApplications: () => Promise<Array<{
        id: string;
        displayName: string;
        executablePath?: string;
        processName?: string;
        installed: boolean;
        custom: boolean;
        elevated: boolean;
        icon?: string;
      }>>;
      selectExecutable: () => Promise<string | undefined>;
      addApplication: (request: {
        id: string;
        displayName: string;
        executablePath: string;
        args?: string[];
        processName?: string;
        elevated?: boolean;
      }) => Promise<{ succeeded: boolean; message: string }>;
      updateApplication: (request: {
        id: string;
        displayName: string;
        executablePath: string;
        args?: string[];
        processName?: string;
        elevated?: boolean;
      }) => Promise<{ succeeded: boolean; message: string }>;
      removeApplication: (applicationId: string) => Promise<{ succeeded: boolean; message: string }>;
      testApplication: (applicationId: string) => Promise<{ succeeded: boolean; message: string }>;
      openUrl: (url: string, browserId?: "chrome" | "edge") => Promise<{ succeeded: boolean; message: string }>;
      openFolder: (folder: string) => Promise<{ succeeded: boolean; message: string }>;
      searchFiles: (request: {
        query: string;
        extension?: string;
        maxResults?: number;
        recentOnly?: boolean;
        folderPath?: string;
        modifiedAfter?: string;
        modifiedBefore?: string;
        requestId?: string;
      }) => Promise<{
        results: Array<{
          name: string;
          path: string;
          extension: string;
          sizeBytes: number;
          modifiedAt: string;
          folderPath: string;
          relativePath: string;
        }>;
        warnings: string[];
        cancelled: boolean;
        scannedFiles: number;
        scanLimitReached: boolean;
      }>;
      cancelFileSearch: (requestId: string) => Promise<boolean>;
      openFile: (filePath: string) => Promise<{ succeeded: boolean; message: string }>;
      openContainingFolder: (filePath: string) => Promise<{ succeeded: boolean; message: string }>;
      listApprovedFolders: () => Promise<string[]>;
      addApprovedFolder: () => Promise<string[]>;
      removeApprovedFolder: (folder: string) => Promise<string[]>;
      getStartupEnabled: () => Promise<boolean>;
      setStartupEnabled: (enabled: boolean) => Promise<boolean>;
      getBackgroundEnabled: () => Promise<boolean>;
      setBackgroundEnabled: (enabled: boolean) => Promise<boolean>;
      getRuntimeStatus: () => Promise<{
        platform: string;
        desktopRuntime: boolean;
        backgroundEnabled: boolean;
        startupEnabled: boolean;
        trayActive: boolean;
      }>;
      setMicrophoneStatus: (status: string) => Promise<void>;
      setCameraStatus: (status: string) => Promise<void>;
      setWakeStatus: (status: string) => Promise<void>;
      browserStatus: () => Promise<{ available: boolean; active: boolean; url?: string; title?: string }>;
      browserOpen: (url: string) => Promise<{ succeeded: boolean; message: string; url: string; title: string }>;
      browserSearch: (query: string) => Promise<{
        succeeded: boolean;
        message: string;
        results: Array<{ title: string; url: string; snippet: string }>;
      }>;
      browserRead: () => Promise<{
        succeeded: boolean;
        message: string;
        title: string;
        url: string;
        text: string;
        links: Array<{ text: string; url: string }>;
      }>;
      browserClose: () => Promise<{ succeeded: boolean; message: string }>;
      onDesktopEvent: (channel: string, callback: () => void) => () => void;
      showWindow: () => Promise<void>;
      exit: () => Promise<void>;
    };
  }
}
