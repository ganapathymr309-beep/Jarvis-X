import { useEffect, useRef, useState } from "react";
import { CameraManager, type CameraStatus, type RecognizedGesture } from "./camera";

export function CameraPanel({ onStatusChange }: { onStatusChange: (status: CameraStatus) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const managerRef = useRef(new CameraManager());
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState("");
  const [cameraEnabled, setCameraEnabled] = useState(false);
  const [gestureEnabled, setGestureEnabled] = useState(false);
  const [sensitivity, setSensitivity] = useState(0.65);
  const [status, setStatus] = useState<CameraStatus>("off");
  const [gesture, setGesture] = useState<RecognizedGesture | undefined>();
  const [message, setMessage] = useState("Camera is off.");

  useEffect(() => {
    onStatusChange(status);
  }, [status, onStatusChange]);

  useEffect(() => {
    const desktop = window.jarvisDesktop;
    const unsubscribeEnable = desktop?.onDesktopEvent("desktop:enable-camera", () => setCameraEnabled(true));
    const unsubscribeDisable = desktop?.onDesktopEvent("desktop:disable-camera", () => {
      managerRef.current.stop();
      setCameraEnabled(false);
      setGestureEnabled(false);
      setStatus("off");
      setGesture(undefined);
      setMessage("Camera is off.");
    });
    return () => {
      unsubscribeEnable?.();
      unsubscribeDisable?.();
    };
  }, []);

  useEffect(() => {
    const refreshDevices = () => {
      void managerRef.current.enumerateDevices()
        .then(setDevices)
        .catch(() => setDevices([]));
    };
    refreshDevices();
    navigator.mediaDevices?.addEventListener("devicechange", refreshDevices);
    return () => {
      navigator.mediaDevices?.removeEventListener("devicechange", refreshDevices);
      managerRef.current.stop();
    };
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!cameraEnabled || !video) return;
    let cancelled = false;
    setStatus("requesting");
    setMessage("Requesting camera permission…");
    void managerRef.current.start(video, deviceId)
      .then((started) => {
        if (cancelled || !started) return;
        setStatus("active");
        setMessage("Camera preview is active.");
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const name = error instanceof Error ? error.name : "";
        const nextStatus: CameraStatus = name === "NotAllowedError" || name === "SecurityError"
          ? "denied"
          : name === "NotReadableError" || name === "TrackStartError"
            ? "in-use"
            : name === "NotFoundError" || name === "DevicesNotFoundError"
              ? "unavailable"
              : "error";
        setStatus(nextStatus);
        setMessage(error instanceof Error ? error.message : "Camera initialization failed.");
      });
    return () => { cancelled = true; };
  }, [cameraEnabled, deviceId]);

  useEffect(() => {
    const video = videoRef.current;
    if (!cameraEnabled || !gestureEnabled || !video) {
      managerRef.current.stopGestures();
      return;
    }
    void managerRef.current.enableGestures(
      video,
      sensitivity,
      (detected) => setGesture(detected),
      (error) => {
        setGestureEnabled(false);
        setMessage(error.message);
      }
    );
    return () => managerRef.current.stopGestures();
  }, [cameraEnabled, gestureEnabled, sensitivity]);

  const toggleCamera = () => {
    if (cameraEnabled) {
      managerRef.current.stop();
      setCameraEnabled(false);
      setGestureEnabled(false);
      setStatus("off");
      setGesture(undefined);
      setMessage("Camera is off.");
    } else {
      setCameraEnabled(true);
    }
  };

  return (
    <section className="camera-control">
      <div className="voice-settings-heading">
        <div><span className="heading-kicker">CAMERA / PRIVACY CONTROL</span><h3>Camera and gestures</h3></div>
        <span className={`voice-capability ${status === "active" ? "good" : status === "denied" || status === "error" || status === "in-use" ? "bad" : "unknown"}`}>
          {status.toUpperCase()}
        </span>
      </div>
      <div className="camera-grid">
        <video ref={videoRef} muted playsInline autoPlay aria-label="Live camera preview" />
        <div>
          <p aria-live="polite">{message}</p>
          <label className="voice-setting" htmlFor="camera-device">
            <span>Camera device</span>
            <select id="camera-device" value={deviceId} onChange={(event) => setDeviceId(event.target.value)} disabled={!cameraEnabled}>
              <option value="">System default</option>
              {devices.map((device, index) => <option key={device.deviceId} value={device.deviceId}>{device.label || `Camera ${index + 1}`}</option>)}
            </select>
          </label>
          <label className="voice-checkbox">
            <input type="checkbox" checked={gestureEnabled} disabled={!cameraEnabled} onChange={(event) => setGestureEnabled(event.target.checked)} />
            <span><strong>Gesture recognition</strong><small>MediaPipe hand landmarks; gestures do not execute sensitive actions.</small></span>
          </label>
          <label className="voice-setting" htmlFor="gesture-sensitivity">
            <span>Gesture sensitivity: {Math.round(sensitivity * 100)}%</span>
            <input id="gesture-sensitivity" type="range" min="0" max="1" step="0.05" value={sensitivity} onChange={(event) => setSensitivity(Number(event.target.value))} />
          </label>
          <p>Detected gesture: <strong>{gesture?.replace(/_/g, " ") ?? "None"}</strong></p>
          <button className="primary-button" type="button" onClick={toggleCamera}>
            {cameraEnabled ? "Disable camera" : "Enable camera"}
          </button>
        </div>
      </div>
    </section>
  );
}
