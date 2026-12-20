import { useEffect, useRef, useState } from "react";

type FileResult = {
  name: string;
  path: string;
  extension: string;
  sizeBytes: number;
  modifiedAt: string;
  folderPath: string;
  relativePath: string;
};

export function FilesPanel() {
  const desktop = window.jarvisDesktop;
  const [folders, setFolders] = useState<string[]>([]);
  const [folderPath, setFolderPath] = useState("");
  const [query, setQuery] = useState("");
  const [fileType, setFileType] = useState("");
  const [modifiedRange, setModifiedRange] = useState("any");
  const [results, setResults] = useState<FileResult[]>([]);
  const [status, setStatus] = useState(desktop ? "Select a folder and search approved files." : "Files require the Electron desktop runtime.");
  const [searching, setSearching] = useState(false);
  const requestIdRef = useRef("");

  useEffect(() => {
    if (!desktop) return;
    void desktop.listApprovedFolders()
      .then((values) => {
        setFolders(values);
        setFolderPath(values[0] ?? "");
      })
      .catch((error: unknown) => setStatus(error instanceof Error ? error.message : "Approved folders unavailable."));
  }, [desktop]);

  const search = async () => {
    if (!desktop || !folderPath || (!query.trim() && !fileType)) return;
    const requestId = crypto.randomUUID();
    requestIdRef.current = requestId;
    setSearching(true);
    setStatus("Searching approved folders…");
    const now = Date.now();
    const modifiedAfter = modifiedRange === "today"
      ? new Date(now - 24 * 60 * 60 * 1000).toISOString()
      : modifiedRange === "week"
        ? new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString()
        : modifiedRange === "month"
          ? new Date(now - 30 * 24 * 60 * 60 * 1000).toISOString()
          : undefined;
    try {
      const response = await desktop.searchFiles({
        query: query.trim(),
        extension: fileType || undefined,
        folderPath,
        maxResults: 50,
        recentOnly: modifiedRange === "recent",
        modifiedAfter,
        requestId
      });
      if (requestIdRef.current !== requestId) return;
      setResults(response.results);
      setStatus(response.warnings.length > 0
        ? `${response.results.length} file(s) found after ${response.scannedFiles} scanned. ${response.warnings.join(" ")}`
        : `${response.results.length} file(s) found after ${response.scannedFiles} scanned.`);
    } catch (error) {
      if (requestIdRef.current !== requestId) return;
      setStatus(error instanceof Error ? error.message : "File search failed.");
    } finally {
      if (requestIdRef.current === requestId) setSearching(false);
    }
  };

  const cancel = async () => {
    if (!desktop || !requestIdRef.current) return;
    const requestId = requestIdRef.current;
    requestIdRef.current = "";
    setSearching(false);
    setStatus("File search cancelled.");
    try {
      await desktop.cancelFileSearch(requestId);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Could not cancel file search.");
    }
  };

  const openFile = async (file: FileResult) => {
    if (!desktop) return;
    try {
      const result = await desktop.openFile(file.path);
      setStatus(result.message);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "The file could not be opened.");
    }
  };

  const openContainingFolder = async (file: FileResult) => {
    if (!desktop) return;
    try {
      const result = await desktop.openContainingFolder(file.path);
      setStatus(result.message);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "The containing folder could not be opened.");
    }
  };

  return (
    <section className="files-panel">
      <div className="section-heading">
        <div><span className="heading-kicker">DESKTOP / APPROVED FILES</span><h2>Files</h2></div>
        <span className={`settings-chip ${desktop ? "good" : "bad"}`}>{desktop ? "APPROVED-FOLDER ACCESS" : "DESKTOP REQUIRED"}</span>
      </div>
      <p aria-live="polite">{status}</p>
      <div className="file-search-controls">
        <label>
          <span>Filename or partial name</span>
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Campus Care, report, project…" />
        </label>
        <label>
          <span>Approved folder</span>
          <select value={folderPath} onChange={(event) => setFolderPath(event.target.value)} disabled={!desktop}>
            {folders.map((folder) => <option key={folder} value={folder}>{folder}</option>)}
          </select>
        </label>
        <label>
          <span>File type</span>
          <select value={fileType} onChange={(event) => setFileType(event.target.value)}>
            <option value="">All supported types</option>
            {["pdf", "docx", "xlsx", "pptx", "txt", "py", "js", "ts", "html", "css", "png", "jpg", "jpeg"].map((type) =>
              <option key={type} value={type}>{type.toUpperCase()}</option>)}
          </select>
        </label>
        <label>
          <span>Modified</span>
          <select value={modifiedRange} onChange={(event) => setModifiedRange(event.target.value)}>
            <option value="any">Any date</option>
            <option value="today">Last 24 hours</option>
            <option value="week">Last 7 days</option>
            <option value="month">Last 30 days</option>
            <option value="recent">Recently modified</option>
          </select>
        </label>
      </div>
      <div className="voice-actions">
        <button className="primary-button" type="button"
          disabled={!desktop || searching || !folderPath || (!query.trim() && !fileType)}
          onClick={() => void search()}>{searching ? "Searching…" : "Search files"}</button>
        {searching && <button type="button" onClick={() => void cancel()}>Cancel search</button>}
      </div>
      <div className="file-results">
        {results.map((file) => (
          <article className="file-result" key={file.path}>
            <div>
              <strong>{file.name}</strong>
              <span>{file.extension.toUpperCase()} · {(file.sizeBytes / 1024).toFixed(1)} KB</span>
              <span>{file.folderPath} · {file.relativePath}</span>
              <span>{new Date(file.modifiedAt).toLocaleString()}</span>
            </div>
            <div className="file-result-actions">
              <button className="primary-button" type="button" onClick={() => void openFile(file)}>Open file</button>
              <button type="button" onClick={() => void openContainingFolder(file)}>Open containing folder</button>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
