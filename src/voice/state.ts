export type VoiceState =
  | "INITIALIZING"
  | "WAKE_LISTENING"
  | "WAKE_DETECTED"
  | "SPEECH_RECOGNITION"
  | "PROCESSING"
  | "SPEAKING"
  | "WAITING_FOR_FOLLOW_UP"
  | "ERROR";

export type VoiceStateEvent =
  | "initialize"
  | "wake-listening"
  | "wake-detected"
  | "recognize"
  | "process"
  | "speak"
  | "follow-up"
  | "error"
  | "sleep";

export function transitionVoiceState(state: VoiceState, event: VoiceStateEvent): VoiceState {
  if (event === "error") return "ERROR";
  if (event === "sleep") return "INITIALIZING";
  if (event === "initialize") return "INITIALIZING";
  if (event === "wake-listening") return "WAKE_LISTENING";
  if (event === "wake-detected") return state === "WAKE_LISTENING" ? "WAKE_DETECTED" : state;
  if (event === "recognize") return state === "INITIALIZING" || state === "WAKE_DETECTED" || state === "WAITING_FOR_FOLLOW_UP" ? "SPEECH_RECOGNITION" : state;
  if (event === "process") return state === "INITIALIZING" || state === "SPEECH_RECOGNITION" ? "PROCESSING" : state;
  if (event === "speak") return state === "INITIALIZING" || state === "PROCESSING" ? "SPEAKING" : state;
  if (event === "follow-up") return state === "SPEAKING" ? "WAITING_FOR_FOLLOW_UP" : state;
  return state;
}
