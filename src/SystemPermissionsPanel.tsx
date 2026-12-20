import { CameraPanel } from "./CameraPanel";
import { DesktopPanel } from "./DesktopPanel";
import type { CameraStatus } from "./camera";
import type { VoiceSettings } from "./voice/config";

type Props = {
  microphone: string;
  localWakeStatus: string;
  localWakeActive: boolean;
  voiceEnabled: boolean;
  wakeWordEnabled: boolean;
  cameraStatus: CameraStatus;
  requestMicrophonePermission: () => Promise<boolean>;
  enableLocalWake: () => Promise<void>;
  updateVoiceSettings: (update: Partial<VoiceSettings>) => void;
  startListening: () => Promise<void>;
  stopListening: () => void;
  onCameraStatusChange: (status: CameraStatus) => void;
};

export function SystemPermissionsPanel({
  microphone,
  localWakeStatus,
  localWakeActive,
  voiceEnabled,
  wakeWordEnabled,
  cameraStatus,
  requestMicrophonePermission,
  enableLocalWake,
  updateVoiceSettings,
  startListening,
  stopListening,
  onCameraStatusChange
}: Props) {
  const desktop = window.jarvisDesktop;
  const cards = [
    ["Desktop runtime", desktop ? "Electron secure runtime" : "Browser-only runtime"],
    ["Microphone", microphone],
    ["Wake-word engine", localWakeStatus],
    ["Camera", cameraStatus],
    ["Application access", desktop ? "Allowlisted IPC" : "Unavailable"],
    ["Filesystem access", desktop ? "Approved folders only" : "Unavailable"],
    ["Chrome automation", desktop ? "Playwright core available" : "Unavailable"],
    ["Background operation", desktop ? "Tray process" : "Unavailable"]
  ];

  return (
    <section className="permissions-panel">
      <div className="section-heading">
        <div><span className="heading-kicker">SYSTEM / CONTROLLED ACCESS</span><h2>System Permissions</h2></div>
        <span className={`settings-chip ${desktop ? "good" : "bad"}`}>{desktop ? "DESKTOP IPC ACTIVE" : "BROWSER MODE"}</span>
      </div>
      <div className="permission-grid">
        {cards.map(([label, value]) => (
          <article key={label}><span>{label}</span><strong>{value}</strong></article>
        ))}
      </div>
      <div className="voice-actions">
        <button className="primary-button" type="button" onClick={() => void requestMicrophonePermission()}>Test microphone permission</button>
        <button className="primary-button" type="button" disabled={!voiceEnabled} onClick={() => void startListening()}>Start command listening</button>
        <button type="button" onClick={stopListening}>Stop command listening</button>
        <button className="primary-button" type="button" onClick={() => {
          updateVoiceSettings({ enabled: true, wakeWordEnabled: true });
          void enableLocalWake();
        }}>Enable voice and wake</button>
        <button type="button" onClick={() => updateVoiceSettings({ enabled: false, wakeWordEnabled: false })}>Disable voice</button>
        <button type="button" disabled={!wakeWordEnabled} onClick={() => updateVoiceSettings({ wakeWordEnabled: false })}>Pause wake</button>
        <button type="button" disabled={wakeWordEnabled || !voiceEnabled} onClick={() => void enableLocalWake()}>Resume wake</button>
      </div>
      <p className="permission-note">
        Wake state: {localWakeActive ? "active" : "inactive"} · microphone status: {microphone}.
        Camera and microphone controls require explicit user action.
      </p>
      <CameraPanel onStatusChange={onCameraStatusChange} />
      <DesktopPanel />
    </section>
  );
}
