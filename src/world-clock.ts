export type ClockPreferences = {
  timeZone: string | null;
  hourCycle: "12" | "24";
  showSeconds: boolean;
  showDate: boolean;
  showTimeZone: boolean;
  worldTimeZones: string[];
};

export type CountryOption = { code: string; name: string };

const fallbackTimeZones = [
  "UTC",
  "Asia/Kolkata",
  "America/New_York",
  "America/Los_Angeles",
  "Europe/London",
  "Europe/Berlin",
  "Asia/Tokyo",
  "Australia/Sydney",
  "Asia/Singapore",
  "Asia/Dubai",
  "America/Toronto"
];

const defaultZonesByCountry: Record<string, string> = {
  AE: "Asia/Dubai",
  AU: "Australia/Sydney",
  CA: "America/Toronto",
  DE: "Europe/Berlin",
  GB: "Europe/London",
  IN: "Asia/Kolkata",
  JP: "Asia/Tokyo",
  SG: "Asia/Singapore",
  US: "America/New_York"
};

export const DEFAULT_CLOCK_PREFERENCES: ClockPreferences = {
  timeZone: null,
  hourCycle: "12",
  showSeconds: true,
  showDate: true,
  showTimeZone: true,
  worldTimeZones: []
};

const intlWithZoneList = Intl as typeof Intl & {
  supportedValuesOf?: (key: "timeZone") => string[];
};

export const supportedTimeZones = intlWithZoneList.supportedValuesOf
  ? intlWithZoneList.supportedValuesOf("timeZone")
  : fallbackTimeZones;

const displayNames = new Intl.DisplayNames(["en"], { type: "region" });

export const countryOptions: CountryOption[] = Array.from({ length: 26 * 26 }, (_, index) => {
  const first = String.fromCharCode(65 + Math.floor(index / 26));
  const second = String.fromCharCode(65 + (index % 26));
  const code = `${first}${second}`;
  const name = displayNames.of(code);
  return name && name !== code ? [{ code, name }] : [];
}).flat().sort((left, right) => left.name.localeCompare(right.name));

export function isSupportedTimeZone(value: string): boolean {
  if (!value || value.length > 100) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function normalizeClockPreferences(value: unknown): ClockPreferences {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ...DEFAULT_CLOCK_PREFERENCES };
  const record = value as Record<string, unknown>;
  const timeZone = typeof record.timeZone === "string" && isSupportedTimeZone(record.timeZone)
    ? record.timeZone
    : null;
  const worldTimeZones = Array.isArray(record.worldTimeZones)
    ? Array.from(new Set(record.worldTimeZones.filter(
      (zone): zone is string => typeof zone === "string" && isSupportedTimeZone(zone)
    ))).slice(0, 8)
    : [];
  return {
    timeZone,
    hourCycle: record.hourCycle === "24" ? "24" : "12",
    showSeconds: record.showSeconds !== false,
    showDate: record.showDate !== false,
    showTimeZone: record.showTimeZone !== false,
    worldTimeZones
  };
}

export function countryDefaultTimeZone(countryCode: string): string | undefined {
  return defaultZonesByCountry[countryCode.toUpperCase()];
}

export function formatClockTime(date: Date, timeZone: string | null, hourCycle: "12" | "24", showSeconds: boolean): string {
  return new Intl.DateTimeFormat(undefined, {
    ...(timeZone ? { timeZone } : {}),
    hour: "2-digit",
    minute: "2-digit",
    ...(showSeconds ? { second: "2-digit" } : {}),
    hour12: hourCycle === "12"
  }).format(date);
}

export function formatClockDate(date: Date, timeZone: string | null): string {
  return new Intl.DateTimeFormat(undefined, {
    ...(timeZone ? { timeZone } : {}),
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric"
  }).format(date);
}

export function formatClockZone(date: Date, timeZone: string | null): string {
  const parts = new Intl.DateTimeFormat(undefined, {
    ...(timeZone ? { timeZone } : {}),
    timeZoneName: "short"
  }).formatToParts(date);
  return parts.find((part) => part.type === "timeZoneName")?.value ?? "Local time";
}

export function clockLocationLabel(timeZone: string | null): string {
  return timeZone ? timeZone.replace(/_/g, " ") : "Device local time";
}
