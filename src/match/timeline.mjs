// Years of experience computed in code from role dates (LLMs are unreliable at this):
// parse start/end as written, merge overlapping intervals so concurrent jobs are not double counted.

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };

/** Month index (year*12 + month) or null. `now` makes "Present" testable. */
export function parseDate(s, now = new Date()) {
  if (!s) return null;
  const t = String(s).toLowerCase().trim();
  if (/present|current|now|till date|to date|ongoing/.test(t)) return now.getFullYear() * 12 + now.getMonth();
  let m = t.match(/(\d{1,2})\s*[/.-]\s*(\d{4})/); // 05/2017
  if (m) return Number(m[2]) * 12 + Math.min(11, Math.max(0, Number(m[1]) - 1));
  m = t.match(/(\d{4})\s*[/.-]\s*(\d{1,2})\b/); // 2017-05
  if (m) return Number(m[1]) * 12 + Math.min(11, Math.max(0, Number(m[2]) - 1));
  m = t.match(/([a-z]{3,9})\.?\s*,?\s*(\d{4})/); // Jan 2019, January 2019
  if (m && MONTHS[m[1].slice(0, 4)] !== undefined) return Number(m[2]) * 12 + MONTHS[m[1].slice(0, 4)];
  if (m && MONTHS[m[1].slice(0, 3)] !== undefined) return Number(m[2]) * 12 + MONTHS[m[1].slice(0, 3)];
  m = t.match(/\b(19[5-9]\d|20\d{2})\b/); // 2019
  if (m) return Number(m[1]) * 12;
  return null;
}

/** Total months covered by a set of [start, end] intervals after merging overlaps. */
export function mergedMonths(intervals) {
  const xs = intervals.filter(([a, b]) => a != null && b != null && b >= a).sort((x, y) => x[0] - y[0]);
  let total = 0; let cur = null;
  for (const [a, b] of xs) {
    if (!cur || a > cur[1]) { if (cur) total += cur[1] - cur[0] + 1; cur = [a, b]; } else cur[1] = Math.max(cur[1], b);
  }
  if (cur) total += cur[1] - cur[0] + 1;
  return total;
}

export function roleInterval(role, now) {
  const a = parseDate(role.start, now);
  let b = parseDate(role.end, now);
  if (a != null && b == null && role.end == null) b = a; // unknown end: count the start month only
  return [a, b];
}

/** Months of experience across the given role indexes (merged), and months since the most recent of them ended. */
export function monthsIn(roles, indexes, now = new Date()) {
  const chosen = roles.filter((r) => indexes.has(r.index));
  const ivs = chosen.map((r) => roleInterval(r, now));
  const nowIdx = now.getFullYear() * 12 + now.getMonth();
  const lastEnd = Math.max(-Infinity, ...ivs.map(([, b]) => (b == null ? -Infinity : b)));
  return { months: mergedMonths(ivs), monthsSinceLastUse: Number.isFinite(lastEnd) ? Math.max(0, nowIdx - lastEnd) : null };
}

export const totalMonths = (roles, now) => mergedMonths(roles.map((r) => roleInterval(r, now)));
