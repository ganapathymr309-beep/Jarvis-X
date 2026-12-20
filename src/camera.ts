import { FilesetResolver, HandLandmarker, type NormalizedLandmark } from "@mediapipe/tasks-vision";

export type CameraStatus = "off" | "requesting" | "active" | "denied" | "unavailable" | "in-use" | "error";
export type RecognizedGesture = "open_palm" | "thumbs_up" | "thumbs_down" | "index_finger" | "two_fingers" | "closed_fist";

const WASM_BASE = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22-rc.20250304/wasm";
const HAND_MODEL = "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";

export class CameraManager {
  private stream: MediaStream | undefined;
  private landmarker: HandLandmarker | undefined;
  private frameRequest: number | undefined;
  private lastGesture = "";
  private stableFrames = 0;
  private lastEmittedAt = 0;
  private stopped = false;
  private streamGeneration = 0;
  private video: HTMLVideoElement | undefined;

  async enumerateDevices() {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((device) => device.kind === "videoinput");
  }

  async start(video: HTMLVideoElement, deviceId?: string) {
    const generation = ++this.streamGeneration;
    this.stopStream();
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30, max: 30 }
      },
      audio: false
    });
    if (generation !== this.streamGeneration) {
      stream.getTracks().forEach((track) => track.stop());
      return false;
    }
    this.stream = stream;
    this.video = video;
    video.srcObject = stream;
    await video.play();
    if (generation !== this.streamGeneration) return false;
    for (const track of stream.getTracks()) {
      track.addEventListener("ended", () => {
        this.stopStream();
        video.srcObject = null;
      }, { once: true });
    }
    return true;
  }

  async enableGestures(
    video: HTMLVideoElement,
    sensitivity: number,
    onGesture: (gesture: RecognizedGesture) => void,
    onError: (error: Error) => void
  ) {
    this.stopGestures();
    this.stopped = false;
    try {
      const vision = await FilesetResolver.forVisionTasks(WASM_BASE);
      this.landmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: HAND_MODEL, delegate: "GPU" },
        runningMode: "VIDEO",
        numHands: 1,
        minHandDetectionConfidence: 0.55,
        minHandPresenceConfidence: 0.55,
        minTrackingConfidence: 0.55
      });
      const requiredStableFrames = Math.round(8 - Math.max(0, Math.min(1, sensitivity)) * 5);
      const detect = () => {
        if (this.stopped || !this.landmarker || video.readyState < 2) {
          this.frameRequest = requestAnimationFrame(detect);
          return;
        }
        const result = this.landmarker.detectForVideo(video, performance.now());
        const gesture = result.landmarks[0] ? classifyGesture(result.landmarks[0]) : undefined;
        if (gesture && gesture === this.lastGesture) {
          this.stableFrames += 1;
        } else {
          this.lastGesture = gesture ?? "";
          this.stableFrames = gesture ? 1 : 0;
        }
        const now = performance.now();
        if (gesture && this.stableFrames >= requiredStableFrames && now - this.lastEmittedAt > 1200) {
          this.lastEmittedAt = now;
          onGesture(gesture);
        }
        this.frameRequest = requestAnimationFrame(detect);
      };
      this.frameRequest = requestAnimationFrame(detect);
    } catch (error) {
      this.stopGestures();
      onError(error instanceof Error ? error : new Error("Gesture recognition could not be initialized."));
    }
  }

  stopGestures() {
    this.stopped = true;
    if (this.frameRequest !== undefined) cancelAnimationFrame(this.frameRequest);
    this.frameRequest = undefined;
    this.landmarker?.close();
    this.landmarker = undefined;
    this.lastGesture = "";
    this.stableFrames = 0;
  }

  stop() {
    this.streamGeneration += 1;
    this.stopGestures();
    this.stopStream();
  }

  private stopStream() {
    const stream = this.stream;
    const video = this.video;
    stream?.getTracks().forEach((track) => track.stop());
    if (video && video.srcObject === stream) video.srcObject = null;
    this.stream = undefined;
    this.video = undefined;
  }
}

function isFingerExtended(landmarks: NormalizedLandmark[], tip: number, pip: number) {
  return landmarks[tip].y < landmarks[pip].y - 0.025;
}

function classifyGesture(landmarks: NormalizedLandmark[]): RecognizedGesture | undefined {
  if (landmarks.length < 21) return undefined;
  const index = isFingerExtended(landmarks, 8, 6);
  const middle = isFingerExtended(landmarks, 12, 10);
  const ring = isFingerExtended(landmarks, 16, 14);
  const pinky = isFingerExtended(landmarks, 20, 18);
  const thumbUp = landmarks[4].y < landmarks[2].y - 0.035;
  const thumbDown = landmarks[4].y > landmarks[2].y + 0.035;
  const fingers = [index, middle, ring, pinky].filter(Boolean).length;

  if (fingers === 4) return "open_palm";
  if (fingers === 0 && thumbUp) return "thumbs_up";
  if (fingers === 0 && thumbDown) return "thumbs_down";
  if (fingers === 0) return "closed_fist";
  if (index && !middle && !ring && !pinky) return "index_finger";
  if (index && middle && !ring && !pinky) return "two_fingers";
  return undefined;
}
