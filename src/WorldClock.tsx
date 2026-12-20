import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import {
  clockLocationLabel,
  countryDefaultTimeZone,
  countryOptions,
  formatClockDate,
  formatClockTime,
  formatClockZone,
  isSupportedTimeZone,
  normalizeClockPreferences,
  supportedTimeZones
} from "./world-clock";
import type { ClockPreferences } from "./world-clock";

export function GlobalClock({ preferences }: { preferences: ClockPreferences }) {
  return <ClockReadout preferences={preferences} timeZone={preferences.timeZone} primary />;
}

function ClockReadout({
  preferences, timeZone, primary = false
}: {
  preferences: ClockPreferences;
  timeZone: string | null;
  primary?: boolean;
}) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const update = () => setNow(new Date());
    const timer = window.setInterval(update, 1000);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);

  const time = formatClockTime(now, timeZone, preferences.hourCycle, preferences.showSeconds);
  const date = formatClockDate(now, timeZone);
  const zone = formatClockZone(now, timeZone);

  return <div className={primary ? "global-clock" : "world-clock-card"} aria-label={`${clockLocationLabel(timeZone)} live clock`}>
    <span className="global-clock-label">{primary ? "LIVE CLOCK" : clockLocationLabel(timeZone)}</span>
    <time dateTime={now.toISOString()} title={date}>{time}</time>
    {preferences.showDate && <small className="global-clock-date">{date}</small>}
    {primary && <small>{clockLocationLabel(timeZone)}</small>}
    {preferences.showTimeZone && <small>{zone}</small>}
  </div>;
}

export function ClockSettingsPanel({
  preferences, onChange, saveStatus
}: {
  preferences: ClockPreferences;
  onChange: (preferences: ClockPreferences) => void;
  saveStatus: string;
}) {
  const [countrySearch, setCountrySearch] = useState("");
  const [zoneSearch, setZoneSearch] = useState(preferences.timeZone ?? "");
  const [worldZoneSearch, setWorldZoneSearch] = useState("");
  const [validationMessage, setValidationMessage] = useState("");

  useEffect(() => {
    setZoneSearch(preferences.timeZone ?? "");
  }, [preferences.timeZone]);

  const update = (patch: Partial<ClockPreferences>) => {
    onChange(normalizeClockPreferences({ ...preferences, ...patch }));
  };

  const selectCountry = (value: string) => {
    setCountrySearch(value);
    const country = countryOptions.find((item) => item.name.toLowerCase() === value.trim().toLowerCase());
    const defaultZone = country ? countryDefaultTimeZone(country.code) : undefined;
    if (defaultZone) {
      setZoneSearch(defaultZone);
      update({ timeZone: defaultZone });
      setValidationMessage("");
    }
  };

  const setTimeZone = (event: FormEvent) => {
    event.preventDefault();
    const zone = zoneSearch.trim();
    if (!isSupportedTimeZone(zone)) {
      setValidationMessage("Choose a supported IANA time zone from the suggestions.");
      return;
    }
    update({ timeZone: zone });
    setValidationMessage("");
  };

  const addWorldZone = (event: FormEvent) => {
    event.preventDefault();
    const zone = worldZoneSearch.trim();
    if (!isSupportedTimeZone(zone)) {
      setValidationMessage("Choose a supported IANA time zone from the suggestions.");
      return;
    }
    if (preferences.worldTimeZones.includes(zone)) {
      setValidationMessage("That time zone is already on your World Clock.");
      return;
    }
    if (preferences.worldTimeZones.length >= 8) {
      setValidationMessage("The World Clock supports up to eight saved locations.");
      return;
    }
    update({ worldTimeZones: [...preferences.worldTimeZones, zone] });
    setWorldZoneSearch("");
    setValidationMessage("");
  };

  const moveZone = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= preferences.worldTimeZones.length) return;
    const zones = [...preferences.worldTimeZones];
    [zones[index], zones[target]] = [zones[target]!, zones[index]!];
    update({ worldTimeZones: zones });
  };

  return <section className="clock-settings-panel" aria-label="Time zone settings">
    <div className="voice-settings-heading"><div><span className="heading-kicker">TIME / IANA ZONE</span><h3>Global clock & World Clock</h3></div></div>
    <p className="settings-note-copy">The clock uses your browser and operating-system time. It works offline and never changes the device clock.</p>
    <div className="voice-settings-grid">
      <label className="voice-setting"><span>Search country</span>
        <input value={countrySearch} onChange={(event) => selectCountry(event.target.value)} list="clock-country-options" placeholder="Country name" />
        <datalist id="clock-country-options">{countryOptions.map((country) => <option key={country.code} value={country.name} />)}</datalist>
      </label>
      <form className="voice-setting" onSubmit={setTimeZone}>
        <span>City / IANA time zone</span>
        <input value={zoneSearch} onChange={(event) => setZoneSearch(event.target.value)} list="clock-zone-options" placeholder="Device local time" />
        <datalist id="clock-zone-options">{supportedTimeZones.map((zone) => <option key={zone} value={zone} />)}</datalist>
        <button className="offline-configure-model" type="submit">Set time zone</button>
      </form>
      <label className="voice-setting"><span>Time format</span>
        <select value={preferences.hourCycle} onChange={(event) => update({ hourCycle: event.target.value as ClockPreferences["hourCycle"] })}>
          <option value="12">12-hour</option><option value="24">24-hour</option>
        </select>
      </label>
      <label className="clock-toggle"><input type="checkbox" checked={preferences.showSeconds} onChange={(event) => update({ showSeconds: event.target.checked })} /><span>Show seconds</span></label>
      <label className="clock-toggle"><input type="checkbox" checked={preferences.showDate} onChange={(event) => update({ showDate: event.target.checked })} /><span>Show date</span></label>
      <label className="clock-toggle"><input type="checkbox" checked={preferences.showTimeZone} onChange={(event) => update({ showTimeZone: event.target.checked })} /><span>Show time zone</span></label>
      <button className="secondary-button" type="button" onClick={() => {
        setZoneSearch("");
        setCountrySearch("");
        update({ timeZone: null });
        setValidationMessage("");
      }}>Use device local time</button>
    </div>
    <div className="world-clock-settings">
      <div><span className="heading-kicker">SAVED LOCATIONS</span><h4>World Clock</h4></div>
      <form className="world-clock-add" onSubmit={addWorldZone}>
        <input value={worldZoneSearch} onChange={(event) => setWorldZoneSearch(event.target.value)} list="clock-zone-options" placeholder="Add an IANA time zone" aria-label="Add world clock time zone" />
        <button className="secondary-button" type="submit">Add location</button>
      </form>
      {preferences.worldTimeZones.length > 0 && <div className="world-clock-list">
        {preferences.worldTimeZones.map((zone, index) => <div key={zone}>
          <span>{zone.replace(/_/g, " ")}</span>
          <button type="button" onClick={() => moveZone(index, -1)} disabled={index === 0} aria-label={`Move ${zone} up`}>↑</button>
          <button type="button" onClick={() => moveZone(index, 1)} disabled={index === preferences.worldTimeZones.length - 1} aria-label={`Move ${zone} down`}>↓</button>
          <button type="button" onClick={() => update({ worldTimeZones: preferences.worldTimeZones.filter((item) => item !== zone) })} aria-label={`Remove ${zone}`}>×</button>
        </div>)}
      </div>}
      {preferences.worldTimeZones.length > 0 && <div className="world-clock-display-grid">
        {preferences.worldTimeZones.map((zone) => <ClockReadout key={zone} preferences={preferences} timeZone={zone} />)}
      </div>}
      {validationMessage && <p className="clock-save-status" role="alert">{validationMessage}</p>}
      {saveStatus && <p className="clock-save-status" role="status">{saveStatus}</p>}
    </div>
  </section>;
}
