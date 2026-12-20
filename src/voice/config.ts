export type WakeWordConfig = {
  phrase: string;
};

export interface WakeWordDetector {
  start(config: WakeWordConfig, onDetected: () => void): Promise<void>;
  stop(): Promise<void>;
}

export function isLoopbackServiceUrl(value: string, protocols: readonly string[] = ["http:", "https:", "ws:", "wss:"]): boolean {
  try {
    const url = new URL(value);
    return protocols.includes(url.protocol) &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export type VoiceSettings = {
  enabled: boolean;
  wakeWordEnabled: boolean;
  continuousConversation: boolean;
  listeningTimeoutMs: number;
  wakeSensitivity: number;
  microphoneDeviceId: string;
  autoSpeakVoiceReplies: boolean;
  language: string;
  voiceURI: string;
  speechRate: number;
  volume: number;
  muted: boolean;
  wakeWord: WakeWordConfig;
};

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  enabled: true,
  wakeWordEnabled: false,
  continuousConversation: false,
  listeningTimeoutMs: 10000,
  wakeSensitivity: 0.5,
  microphoneDeviceId: "",
  autoSpeakVoiceReplies: true,
  language: "en-US",
  voiceURI: "",
  speechRate: 1,
  volume: 1,
  muted: false,
  wakeWord: { phrase: "Hey JARVIS" }
};

export function loadVoiceSettings(storageKey: string): VoiceSettings {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) || "null") as Partial<VoiceSettings> | null;
    if (!stored) return DEFAULT_VOICE_SETTINGS;
    return {
      enabled: typeof stored.enabled === "boolean" ? stored.enabled : DEFAULT_VOICE_SETTINGS.enabled,
      wakeWordEnabled: typeof stored.wakeWordEnabled === "boolean" ? stored.wakeWordEnabled : DEFAULT_VOICE_SETTINGS.wakeWordEnabled,
      continuousConversation: typeof stored.continuousConversation === "boolean" ? stored.continuousConversation : DEFAULT_VOICE_SETTINGS.continuousConversation,
      listeningTimeoutMs: typeof stored.listeningTimeoutMs === "number" && stored.listeningTimeoutMs >= 3000 && stored.listeningTimeoutMs <= 60000
        ? stored.listeningTimeoutMs
        : DEFAULT_VOICE_SETTINGS.listeningTimeoutMs,
      wakeSensitivity: typeof stored.wakeSensitivity === "number" && stored.wakeSensitivity >= 0 && stored.wakeSensitivity <= 1
        ? stored.wakeSensitivity
        : DEFAULT_VOICE_SETTINGS.wakeSensitivity,
      microphoneDeviceId: typeof stored.microphoneDeviceId === "string" ? stored.microphoneDeviceId.slice(0, 256) : "",
      autoSpeakVoiceReplies: typeof stored.autoSpeakVoiceReplies === "boolean"
        ? stored.autoSpeakVoiceReplies
        : DEFAULT_VOICE_SETTINGS.autoSpeakVoiceReplies,
      language: typeof stored.language === "string" && /^[a-z]{2,3}(?:-[A-Z]{2})?$/.test(stored.language)
        ? stored.language
        : DEFAULT_VOICE_SETTINGS.language,
      voiceURI: typeof stored.voiceURI === "string" ? stored.voiceURI.slice(0, 256) : "",
      speechRate: typeof stored.speechRate === "number" && stored.speechRate >= 0.5 && stored.speechRate <= 2
        ? stored.speechRate
        : DEFAULT_VOICE_SETTINGS.speechRate,
      volume: typeof stored.volume === "number" && stored.volume >= 0 && stored.volume <= 1
        ? stored.volume
        : DEFAULT_VOICE_SETTINGS.volume,
      muted: typeof stored.muted === "boolean" ? stored.muted : DEFAULT_VOICE_SETTINGS.muted,
      wakeWord: { phrase: DEFAULT_VOICE_SETTINGS.wakeWord.phrase }
    };
  } catch {
    return DEFAULT_VOICE_SETTINGS;
  }
}
