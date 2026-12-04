/** "30s" / "15m" / "1h" to milliseconds. */
export function parseDuration(s: string): number {
  const m = /^(\d+)\s*(s|m|h)$/.exec(s.trim());
  if (!m) throw new Error(`invalid interval "${s}" (use e.g. 30s, 15m, 1h)`);
  return Number(m[1]) * { s: 1_000, m: 60_000, h: 3_600_000 }[m[2] as "s" | "m" | "h"];
}

/** 24-hour HH:MM in local time, independent of the system locale. */
export function hhmm(d: Date): string {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
