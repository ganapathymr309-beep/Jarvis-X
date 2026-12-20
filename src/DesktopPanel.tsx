import { useEffect, useState } from "react";

type FileResult = {
  name: string;
  path: string;
  extension: string;
  sizeBytes: number;
  modifiedAt: string;
};

type SearchResult = { title: string; url: string; snippet: string };

export function DesktopPanel() {
  const desktop = window.jarvisDesktop;
  const [startup, setStartup] = useState(false);
  const [background, setBackground] = useState(true);
  const [folders, setFolders] = useState<string[]>([]);
  const [selectedFolder, setSelectedFolder] = useState("");
  const [status, setStatus] = useState(desktop ? "Electron desktop runtime ready." : "Browser runtime; desktop IPC unavailable.");
  const [runtimeStatus, setRuntimeStatus] = useState("");
  const [browserStatus, setBrowserStatus] = useState("Checking Chrome automation…");
  const [browserUrl, setBrowserUrl] = useState("https://www.google.com");
  const [browserQuery, setBrowserQuery] = useState("");
  const [browserResults, setBrowserResults] = useState<SearchResult[]>([]);
  const [pageText, setPageText] = useState("");
  const [fileQuery, setFileQuery] = useState("");
  const [fileExtension, setFileExtension] = useState("");
  const [fileResults, setFileResults] = useState<FileResult[]>([]);

  useEffect(() => {
    if (!desktop) return;
    void desktop.getStartupEnabled().then(setStartup).catch(() => undefined);
    void desktop.getBackgroundEnabled().then(setBackground).catch(() => undefined);
    void desktop.getRuntimeStatus().then((value) =>
      setRuntimeStatus(`${value.platform} · tray ${value.trayActive ? "active" : "inactive"} · background ${value.backgroundEnabled ? "enabled" : "disabled"}`)
    ).catch(() => setRuntimeStatus("Runtime status unavailable."));
    void desktop.listApprovedFolders().then((values) => {
      setFolders(values);
      setSelectedFolder(values[0] ?? "");
    }).catch(() => undefined);
    void refreshBrowserStatus();
  }, [desktop]);

  const refreshBrowserStatus = async () => {
    if (!desktop) return;
    try {
      const value = await desktop.browserStatus();
      setBrowserStatus(value.available
        ? `${value.active ? "Active" : "Available"}${value.title ? ` · ${value.title}` : ""}`
        : "Google Chrome was not found.");
    } catch (error) {
      setBrowserStatus(error instanceof Error ? error.message : "Chrome automation status unavailable.");
    }
  };

  const run = async (operation: () => Promise<{ succeeded: boolean; message: string }>) => {
    try {
      const result = await operation();
      setStatus(result.message);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Desktop action failed.");
    }
  };

  const setWindowsStartup = async (enabled: boolean) => {
    if (!desktop) return;
    try {
      setStartup(await desktop.setStartupEnabled(enabled));
      setStatus(enabled ? "Windows startup enabled." : "Windows startup disabled.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Windows startup setting failed.");
    }
  };

  const setBackgroundMode = async (enabled: boolean) => {
    if (!desktop) return;
    try {
      setBackground(await desktop.setBackgroundEnabled(enabled));
      setStatus(enabled ? "Background mode enabled." : "Background mode disabled.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Background setting failed.");
    }
  };

  const addFolder = async () => {
    if (!desktop) return;
    try {
      const values = await desktop.addApprovedFolder();
      setFolders(values);
      setSelectedFolder(values[values.length - 1] ?? "");
      setStatus("Approved folder list updated.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Could not add approved folder.");
    }
  };

  const searchFiles = async () => {
    if (!desktop || !fileQuery.trim()) return;
    try {
      const response = await desktop.searchFiles({
        query: fileQuery.trim(),
        extension: fileExtension || undefined,
        maxResults: 25,
        recentOnly: false
      });
      setFileResults(response.results);
      setStatus("Approved-folder file search completed.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "File search failed.");
    }
  };

  const openBrowserUrl = async () => {
    if (!desktop) return;
    try {
      const result = await desktop.browserOpen(browserUrl);
      setStatus(result.message);
      await refreshBrowserStatus();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Chrome automation failed.");
    }
  };

  const searchBrowser = async () => {
    if (!desktop || !browserQuery.trim()) return;
    try {
      const result = await desktop.browserSearch(browserQuery.trim());
      setBrowserResults(result.results);
      setStatus(result.message);
      await refreshBrowserStatus();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Chrome search failed.");
    }
  };

  const readBrowser = async () => {
    if (!desktop) return;
    try {
      const result = await desktop.browserRead();
      setPageText(result.text);
      setStatus(`Read ${result.title || result.url}.`);
      await refreshBrowserStatus();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Could not read the active page.");
    }
  };

  return (
    <section className="desktop-control">
      <div className="voice-settings-heading">
        <div><span className="heading-kicker">DESKTOP / TRUSTED RUNTIME</span><h3>Windows desktop control</h3></div>
        <span className={`voice-capability ${desktop ? "good" : "unknown"}`}>{desktop ? "ELECTRON READY" : "BROWSER MODE"}</span>
      </div>
      <p aria-live="polite">{status}</p>
      {runtimeStatus && <p>{runtimeStatus}</p>}
      <div className="voice-actions">
        <button className="primary-button" type="button" disabled={!desktop} onClick={() => void run(() => desktop!.openApp("calculator"))}>Open Calculator</button>
        <button className="primary-button" type="button" disabled={!desktop} onClick={() => void run(() => desktop!.openApp("chrome"))}>Open Chrome</button>
        <button className="primary-button" type="button" disabled={!desktop} onClick={() => void run(() => desktop!.openApp("vscode"))}>Open VS Code</button>
        <button className="primary-button" type="button" disabled={!desktop} onClick={() => void run(() => desktop!.openApp("explorer"))}>Open File Explorer</button>
      </div>
      <label className="voice-checkbox">
        <input type="checkbox" checked={startup} disabled={!desktop} onChange={(event) => void setWindowsStartup(event.target.checked)} />
        <span><strong>Start JARVIS with Windows</strong><small>Explicit opt-in; JARVIS starts in the system tray.</small></span>
      </label>
      <label className="voice-checkbox">
        <input type="checkbox" checked={background} disabled={!desktop} onChange={(event) => void setBackgroundMode(event.target.checked)} />
        <span><strong>Background operation</strong><small>Keep JARVIS alive in the tray when the main window closes.</small></span>
      </label>
      <label className="voice-setting" htmlFor="approved-folder">
        <span>Approved folder</span>
        <select id="approved-folder" value={selectedFolder} onChange={(event) => setSelectedFolder(event.target.value)} disabled={!desktop}>
          {folders.map((folder) => <option key={folder} value={folder}>{folder}</option>)}
        </select>
      </label>
      <div className="voice-actions">
        <button className="primary-button" type="button" disabled={!desktop || !selectedFolder} onClick={() => void run(() => desktop!.openFolder(selectedFolder))}>Open selected folder</button>
        <button className="primary-button" type="button" disabled={!desktop} onClick={() => void addFolder()}>Add approved folder</button>
      </div>

      <div className="desktop-subsection">
        <h4>Approved file search</h4>
        <div className="voice-actions">
          <input aria-label="File name query" value={fileQuery} onChange={(event) => setFileQuery(event.target.value)} placeholder="Filename or project name" />
          <select aria-label="File extension" value={fileExtension} onChange={(event) => setFileExtension(event.target.value)}>
            <option value="">Any supported extension</option>
            {["pdf", "docx", "xlsx", "pptx", "txt", "py", "js", "ts", "html", "css", "jpg", "png"].map((value) =>
              <option key={value} value={value}>{value.toUpperCase()}</option>)}
          </select>
          <button className="primary-button" type="button" disabled={!desktop || !fileQuery.trim()} onClick={() => void searchFiles()}>Search approved folders</button>
        </div>
        {fileResults.map((file) => (
          <div className="desktop-result" key={file.path}>
            <span>{file.name} · {file.extension.toUpperCase()} · {new Date(file.modifiedAt).toLocaleString()}</span>
            <button type="button" disabled={!desktop} onClick={() => void run(() => desktop!.openFile(file.path))}>Open</button>
          </div>
        ))}
      </div>

      <div className="desktop-subsection">
        <h4>Chrome automation</h4>
        <p>{browserStatus}</p>
        <div className="voice-actions">
          <input aria-label="Browser URL" value={browserUrl} onChange={(event) => setBrowserUrl(event.target.value)} />
          <button className="primary-button" type="button" disabled={!desktop} onClick={() => void openBrowserUrl()}>Open in Chrome</button>
        </div>
        <div className="voice-actions">
          <input aria-label="Google search query" value={browserQuery} onChange={(event) => setBrowserQuery(event.target.value)} placeholder="Search Google" />
          <button className="primary-button" type="button" disabled={!desktop || !browserQuery.trim()} onClick={() => void searchBrowser()}>Search Google</button>
          <button className="primary-button" type="button" disabled={!desktop} onClick={() => void readBrowser()}>Read active page</button>
          <button type="button" disabled={!desktop} onClick={() => void run(() => desktop!.browserClose())}>Close browser session</button>
        </div>
        {browserResults.map((result) => (
          <div className="desktop-result" key={result.url}>
            <a href={result.url} target="_blank" rel="noreferrer">{result.title}</a>
            <small>{result.snippet}</small>
          </div>
        ))}
        {pageText && <pre className="browser-page-text">{pageText}</pre>}
      </div>
    </section>
  );
}
