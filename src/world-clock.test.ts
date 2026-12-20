import assert from "node:assert/strict";
import { test } from "node:test";
import {
  countryOptions,
  formatClockDate,
  formatClockTime,
  formatClockZone,
  isSupportedTimeZone,
  normalizeClockPreferences
} from "./world-clock";

test("clock settings validate IANA zones and normalize saved world clocks", () => {
  assert.equal(isSupportedTimeZone("Asia/Kolkata"), true);
  assert.equal(isSupportedTimeZone("not/a-zone"), false);
  assert.equal(countryOptions.some((country) => country.code === "US" && country.name === "United States"), true);
  assert.deepEqual(normalizeClockPreferences({
    timeZone: "America/New_York",
    hourCycle: "24",
    worldTimeZones: ["Europe/London", "Europe/London", "invalid/zone", "Asia/Tokyo"]
  }), {
    timeZone: "America/New_York",
    hourCycle: "24",
    showSeconds: true,
    showDate: true,
    showTimeZone: true,
    worldTimeZones: ["Europe/London", "Asia/Tokyo"]
  });
});

test("clock formatting follows IANA daylight-saving rules and supports both hour cycles", () => {
  const summer = new Date("2026-07-01T12:00:00.000Z");
  const winter = new Date("2026-01-01T12:00:00.000Z");
  assert.notEqual(
    formatClockZone(summer, "America/New_York"),
    formatClockZone(winter, "America/New_York")
  );
  assert.notEqual(
    formatClockTime(summer, "America/New_York", "24", false),
    formatClockTime(summer, "Europe/London", "24", false)
  );
  assert.equal(formatClockTime(summer, "Asia/Tokyo", "24", false).includes(":"), true);
  assert.match(formatClockTime(summer, "Asia/Kolkata", "12", true), /:/);
  assert.match(formatClockDate(summer, "Asia/Kolkata"), /2026/);
});
