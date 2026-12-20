import { useEffect, useState } from "react";

type ApplicationEntry = {
  id: string;
  displayName: string;
  executablePath?: string;
  processName?: string;
  installed: boolean;
  custom: boolean;
  elevated: boolean;
  icon?: string;
};

type ApplicationDraft = {
  id: string;
  displayName: string;
  executablePath: string;
  processName: string;
  elevated: boolean;
};

const EMPTY_DRAFT: ApplicationDraft = {
  id: "",
  displayName: "",
  executablePath: "",
  processName: "",
  elevated: false
};

export function ApplicationsPanel() {
  const desktop = window.jarvisDesktop;
  const [applications, setApplications] = useState<ApplicationEntry[]>([]);
  const [draft, setDraft] = useState<ApplicationDraft>(EMPTY_DRAFT);
  const [editing, setEditing] = useState(false);
  const [status, setStatus] = useState(desktop ? "Loading application registry…" : "Applications require the Electron desktop runtime.");

  const refresh = async () => {
    if (!desktop) return;
    try {
      setApplications(await desktop.listApplications());
      setStatus("Application registry loaded.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Application registry unavailable.");
    }
  };

  useEffect(() => {
    void refresh();
  }, [desktop]);

  const run = async (operation: () => Promise<{ succeeded: boolean; message: string }>) => {
    try {
      const result = await operation();
      setStatus(result.message);
      await refresh();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Application action failed.");
    }
  };

  const selectExecutable = async () => {
    if (!desktop) return;
    try {
      const executablePath = await desktop.selectExecutable();
      if (executablePath) {
        setDraft((current) => ({
          ...current,
          executablePath,
          processName: executablePath.split("\\").pop()?.replace(/\.(exe|cmd|bat)$/i, "") ?? current.processName
        }));
      }
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Executable selection failed.");
    }
  };

  const saveApplication = async () => {
    if (!desktop) return;
    const request = {
      id: draft.id.trim().toLowerCase(),
      displayName: draft.displayName.trim(),
      executablePath: draft.executablePath,
      ...(draft.processName ? { processName: draft.processName } : {}),
      elevated: draft.elevated
    };
    await run(() => editing
      ? desktop.updateApplication(request)
      : desktop.addApplication(request));
    setDraft(EMPTY_DRAFT);
    setEditing(false);
  };

  const editApplication = (application: ApplicationEntry) => {
    setEditing(true);
    setDraft({
      id: application.id,
      displayName: application.displayName,
      executablePath: application.executablePath ?? "",
      processName: application.processName ?? "",
      elevated: application.elevated
    });
  };

  return (
    <section className="applications-panel">
      <div className="section-heading">
        <div><span className="heading-kicker">DESKTOP / APPROVED APPLICATIONS</span><h2>Applications</h2></div>
        <span className={`settings-chip ${desktop ? "good" : "bad"}`}>{desktop ? "ALLOWLIST ACTIVE" : "DESKTOP REQUIRED"}</span>
      </div>
      <p aria-live="polite">{status}</p>
      <div className="application-grid">
        {applications.map((application) => (
          <article className="application-card" key={application.id}>
            {application.icon
              ? <img src={application.icon} alt="" />
              : <span className="application-icon">{application.displayName.slice(0, 1).toUpperCase()}</span>}
            <div>
              <strong>{application.displayName}</strong>
              <small>{application.installed ? "Detected" : "Not detected"} · {application.custom ? "Custom" : "Built-in"}</small>
              <small>{application.executablePath ?? "Registered Windows application"}</small>
            </div>
            <div className="application-actions">
              <button className="primary-button" type="button" disabled={!desktop || !application.installed}
                onClick={() => void run(() => desktop!.testApplication(application.id))}>Launch</button>
              {application.custom && <>
                <button type="button" onClick={() => editApplication(application)}>Edit</button>
                <button type="button" onClick={() => void run(() => desktop!.removeApplication(application.id))}>Remove</button>
              </>}
            </div>
          </article>
        ))}
      </div>

      <div className="application-editor">
        <h3>{editing ? "Edit application" : "Add application"}</h3>
        <div className="voice-settings-grid">
          <label className="voice-setting">
            <span>Application ID</span>
            <input value={draft.id} disabled={editing} onChange={(event) =>
              setDraft((current) => ({ ...current, id: event.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, "") }))} />
          </label>
          <label className="voice-setting">
            <span>Display name</span>
            <input value={draft.displayName} onChange={(event) =>
              setDraft((current) => ({ ...current, displayName: event.target.value }))} />
          </label>
          <label className="voice-setting">
            <span>Executable path</span>
            <input value={draft.executablePath} onChange={(event) =>
              setDraft((current) => ({ ...current, executablePath: event.target.value }))} />
          </label>
          <label className="voice-setting">
            <span>Process name (optional)</span>
            <input value={draft.processName} onChange={(event) =>
              setDraft((current) => ({ ...current, processName: event.target.value }))} />
          </label>
        </div>
        <label className="voice-checkbox">
          <input type="checkbox" checked={draft.elevated} onChange={(event) =>
            setDraft((current) => ({ ...current, elevated: event.target.checked }))} />
          <span><strong>Requires elevation</strong><small>JARVIS asks for confirmation before adding or changing this setting.</small></span>
        </label>
        <div className="voice-actions">
          <button className="primary-button" type="button" disabled={!desktop} onClick={() => void selectExecutable()}>Select executable</button>
          <button className="primary-button" type="button"
            disabled={!desktop || !draft.id || !draft.displayName || !draft.executablePath}
            onClick={() => void saveApplication()}>{editing ? "Save application" : "Add application"}</button>
          {editing && <button type="button" onClick={() => {
            setEditing(false);
            setDraft(EMPTY_DRAFT);
          }}>Cancel edit</button>}
        </div>
      </div>
    </section>
  );
}
