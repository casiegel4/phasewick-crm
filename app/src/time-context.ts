// Shared America/New_York (or AI_TIME_ZONE) "Current date and time" line for AI system prompts.
// Chat Home's buildChatSystem keeps its own "Today's date is …" suffix; Ask AI / proposal draft use nowContextLine only.

export const DEFAULT_AI_TIME_ZONE = "America/New_York";

/** Returns `tz` when Intl accepts it; otherwise DEFAULT_AI_TIME_ZONE. Empty/unset → default. */
export function resolveAiTimeZone(tz?: string | null): string {
  const candidate = String(tz ?? "").trim() || DEFAULT_AI_TIME_ZONE;
  try {
    Intl.DateTimeFormat("en-US", { timeZone: candidate }).format(new Date());
    return candidate;
  } catch {
    return DEFAULT_AI_TIME_ZONE;
  }
}

/** Calendar YYYY-MM-DD in the resolved zone for `now` (Cloudflare Workers–safe via Intl). */
export function calendarDateInZone(now: Date, tz?: string | null): string {
  const zone = resolveAiTimeZone(tz);
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const get = (t: string) => parts.find(p => p.type === t)?.value || "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Display string like "Friday, December 4, 2026, 11:16 PM EST" in the resolved zone. */
export function formatNowDisplay(now: Date, tz?: string | null): { display: string; zone: string } {
  const zone = resolveAiTimeZone(tz);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZoneName: "short"
  }).formatToParts(now);
  const get = (t: string) => parts.find(p => p.type === t)?.value || "";
  const display = `${get("weekday")}, ${get("month")} ${get("day")}, ${get("year")}, ${get("hour")}:${get("minute")} ${get("dayPeriod")} ${get("timeZoneName")}`;
  return { display, zone };
}

/** `Current date and time: <weekday, Month D, YYYY, h:mm AM/PM TZ> (<IANA zone>)` */
export function nowContextLine(now: Date = new Date(), tz?: string | null): string {
  const { display, zone } = formatNowDisplay(now, tz);
  return `Current date and time: ${display} (${zone})`;
}
