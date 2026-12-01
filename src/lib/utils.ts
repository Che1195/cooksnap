import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

/** Merges and deduplicates Tailwind CSS class names using clsx and tailwind-merge. */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function getWeekDates(offset: number = 0): string[] {
  const now = new Date();
  const dayOfWeek = now.getDay();
  const mondayOffset = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const monday = new Date(now);
  monday.setDate(now.getDate() + mondayOffset + offset * 7);

  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  });
}

export function formatWeekRange(dates: string[]): string {
  if (dates.length === 0) return "";
  const start = new Date(dates[0] + "T00:00:00");
  const end = new Date(dates[dates.length - 1] + "T00:00:00");
  const opts: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
  if (dates.length === 1) return start.toLocaleDateString("en-US", opts);
  return `${start.toLocaleDateString("en-US", opts)} – ${end.toLocaleDateString("en-US", opts)}`;
}

/** Returns today's date as YYYY-MM-DD in local time. */
export function getTodayISO(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Calculates the week offset (relative to the current week) for a given date.
 * Used by the schedule picker to jump to the week containing a user-selected date.
 * Returns 0 for dates in the current week, positive for future weeks, negative for past.
 */
export function getWeekOffsetForDate(date: Date): number {
  const today = new Date();
  // Get Monday of the selected date's week
  const dayOfWeek = date.getDay();
  const mondayOffset = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const selectedMonday = new Date(date);
  selectedMonday.setDate(date.getDate() + mondayOffset);
  // Get Monday of current week
  const todayDayOfWeek = today.getDay();
  const todayMondayOffset = todayDayOfWeek === 0 ? -6 : 1 - todayDayOfWeek;
  const currentMonday = new Date(today);
  currentMonday.setDate(today.getDate() + todayMondayOffset);
  // Diff in weeks
  const diffMs = selectedMonday.getTime() - currentMonday.getTime();
  return Math.round(diffMs / (7 * 24 * 60 * 60 * 1000)) || 0;
}

/** Recipe durations use fixed-length days, hours, minutes and seconds. */
function parseISODuration(input: string): number[] | null {
  const match = input.match(/^P(?:(\d+(?:[.,]\d+)?)D)?(?:T(?:(\d+(?:[.,]\d+)?)H)?(?:(\d+(?:[.,]\d+)?)M)?(?:(\d+(?:[.,]\d+)?)S)?)?$/);
  if (!match || !match.slice(1).some(Boolean)) return null;
  if (input.endsWith("T")) return null;
  const components = match.slice(1);
  // ISO permits a fraction only on the smallest supplied unit.
  if (components.some((part, i) => part && /[.,]/.test(part) && components.slice(i + 1).some(Boolean))) return null;
  const values = components.map((part) => Number(part?.replace(",", ".") ?? 0));
  return values.every(Number.isFinite) ? values : null;
}

function durationParts(values: number[]): number[] {
  const [days, hours, minutes, seconds] = values;
  // Keep existing hour/minute displays (including PT90M), carrying only new units.
  // Split decimal fractions before scaling. Subtracting the integral part of
  // 24.1 in binary floating point would turn six minutes into extra seconds.
  function fraction(value: number): number {
    if (value < 1) return value;
    const digits = value.toString().split(".")[1];
    return digits ? Number(`0.${digits}`) : 0;
  }
  const dayHours = Number((fraction(days) * 24).toPrecision(15));
  const wholeHours = Math.floor(days) * 24 + Math.floor(dayHours) + Math.floor(hours);
  const extraSeconds = (fraction(dayHours) + fraction(hours)) * 3600 + fraction(minutes) * 60;
  const totalSeconds = Number((extraSeconds + seconds).toPrecision(15));
  return [
    wholeHours,
    Math.floor(minutes) + Math.floor(totalSeconds / 60),
    Math.floor(totalSeconds) % 60 + fraction(totalSeconds),
  ];
}

function formatISODuration(input: string, units: string[]): string | null {
  const values = parseISODuration(input);
  if (!values) return null;
  return durationParts(values)
    .map((value, index) => value ? `${value}${units[index]}` : "")
    .filter(Boolean)
    .join(" ");
}

export function formatDuration(iso: string | null | undefined): string | null {
  if (!iso || iso === "PT") return null;
  const formatted = formatISODuration(iso, ["h", "m", "s"]);
  return formatted === null ? iso : formatted || null;
}

/** Converts ISO recipe durations to editable text; preserves other source text. */
export function formatDurationForEdit(iso: string | null | undefined): string {
  if (!iso || iso === "PT") return "";
  return formatISODuration(iso, [" hr", " min", " sec"]) ?? iso;
}

/**
 * Parses a human-friendly duration string into ISO 8601 format.
 * Accepts formats like "5 min", "1 hr 30 min", "90", "1h 30m", "1:30".
 * Returns the original string if already ISO, or null if empty/unparseable.
 */
export function parseDurationToISO(input: string | null | undefined): string | null {
  if (!input) return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  // Already ISO 8601
  if (parseISODuration(trimmed)) return trimmed;
  // Do not partially reinterpret malformed or unsupported ISO source text.
  if (/^P(?:T|\d)/.test(trimmed)) return null;

  // "1:30" format
  const colonMatch = trimmed.match(/^(\d+):(\d+)$/);
  if (colonMatch) {
    const h = parseInt(colonMatch[1]);
    const m = parseInt(colonMatch[2]);
    if (!h && !m) return null;
    return `PT${h ? `${h}H` : ""}${m ? `${m}M` : ""}`;
  }

  // Extract hours, minutes and seconds from natural language
  let hours = 0;
  let minutes = 0;
  let seconds = 0;

  const hrMatch = trimmed.match(/(\d+(?:\.\d+)?)\s*(?:hrs?|hours?|h)(?=\s|\d|$)/i);
  if (hrMatch) hours = Number(hrMatch[1]);

  const minMatch = trimmed.match(/(\d+(?:\.\d+)?)\s*(?:mins?|minutes?|m)(?=\s|\d|$)/i);
  if (minMatch) minutes = Number(minMatch[1]);

  const secMatch = trimmed.match(/(\d+(?:\.\d+)?)\s*(?:secs?|seconds?|s)(?=\s|$)/i);
  if (secMatch) seconds = Number(secMatch[1]);

  // Plain number — treat as minutes
  if (!hours && !minutes && !seconds) {
    const plainNum = trimmed.match(/^(\d+)$/);
    if (plainNum) minutes = parseInt(plainNum[1]);
  }

  if (!hours && !minutes && !seconds) return null;
  if ((!Number.isInteger(hours) && (minutes || seconds)) || (!Number.isInteger(minutes) && seconds)) {
    [hours, minutes, seconds] = durationParts([0, hours, minutes, seconds]);
  }
  return `PT${hours ? `${hours}H` : ""}${minutes ? `${minutes}M` : ""}${seconds ? `${seconds}S` : ""}`;
}
