export type JarvisMode = "conversation" | "analysis" | "idle" | "creative" | "execution";

export type JarvisModeActivity = {
  listening: boolean;
  speaking: boolean;
  busy: boolean;
  requestMode: JarvisMode;
  executing: boolean;
  activePage: string;
};

export function detectJarvisMode(activity: JarvisModeActivity): JarvisMode {
  if (activity.listening) return "conversation";
  if (activity.executing) return "execution";
  if (activity.busy) return activity.requestMode;
  if (activity.speaking || activity.activePage === "AI Assistant") return "conversation";
  return "idle";
}

export function classifyRequestMode(message: string): JarvisMode {
  const text = message.toLowerCase();
  if (/\b(code|coding|program|programming|debug|implement|function|algorithm)\b/.test(text)) return "analysis";
  if (/\b(brainstorm|creative|imagine|write|draft|story|poem|ideas|design|invent)\b/.test(text)) return "creative";
  if (/\b(analy[sz]e|compare|explain|debug|solve|reason|evaluate|step by step|why|how does|how do)\b/.test(text)) return "analysis";
  return "conversation";
}

export function jarvisModeLabel(mode: JarvisMode): string {
  return ({
    conversation: "CONVERSATION ACTIVE",
    analysis: "ANALYSIS / SOLVING",
    idle: "RESTING / IDLE",
    creative: "CREATIVE / IMAGINING",
    execution: "EXECUTING"
  })[mode];
}

export function jarvisModeDescription(mode: JarvisMode): string {
  return ({
    conversation: "Ready to listen and respond.",
    analysis: "Your current request is being worked through.",
    idle: "Systems are standing by for your next command.",
    creative: "Your active request is in a creative workflow.",
    execution: "An active agent task is running."
  })[mode];
}
