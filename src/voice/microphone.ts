export type MicrophoneStatus = "permission-needed" | "granted" | "denied" | "unavailable";

export function microphoneStatusFromPermission(state: "granted" | "denied" | "prompt"): MicrophoneStatus {
  if (state === "granted") return "granted";
  if (state === "denied") return "denied";
  return "permission-needed";
}

export function microphoneStatusFromError(error: unknown): MicrophoneStatus {
  const name = error instanceof Error ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError" || name === "not-allowed" || name === "service-not-allowed") {
    return "denied";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError" || name === "audio-capture") {
    return "unavailable";
  }
  return "permission-needed";
}
