export type WakeWordConfig = {
  phrase: string;
};

export interface WakeWordDetector {
  start(config: WakeWordConfig, onDetected: () => void): Promise<void>;
  stop(): Promise<void>;
}

export type VoiceSettings = {
  autoSpeakVoiceReplies: boolean;
  language: string;
  voiceURI: string;
  wakeWord: WakeWordConfig;
};

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  autoSpeakVoiceReplies: true,
  language: "en-US",
  voiceURI: "",
  wakeWord: { phrase: "JARVIS" }
};

export function loadVoiceSettings(storageKey: string): VoiceSettings {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) || "null") as Partial<VoiceSettings> | null;
    if (!stored) return DEFAULT_VOICE_SETTINGS;
    const phrase = typeof stored.wakeWord?.phrase === "string"
      ? stored.wakeWord.phrase.trim().replace(/\s+/g, " ").slice(0, 40)
      : DEFAULT_VOICE_SETTINGS.wakeWord.phrase;
    return {
      autoSpeakVoiceReplies: typeof stored.autoSpeakVoiceReplies === "boolean"
        ? stored.autoSpeakVoiceReplies
        : DEFAULT_VOICE_SETTINGS.autoSpeakVoiceReplies,
      language: typeof stored.language === "string" && /^[a-z]{2,3}(?:-[A-Z]{2})?$/.test(stored.language)
        ? stored.language
        : DEFAULT_VOICE_SETTINGS.language,
      voiceURI: typeof stored.voiceURI === "string" ? stored.voiceURI.slice(0, 256) : "",
      wakeWord: { phrase: phrase || DEFAULT_VOICE_SETTINGS.wakeWord.phrase }
    };
  } catch {
    return DEFAULT_VOICE_SETTINGS;
  }
}
