// Profile timestamps arrive as ISO 8601 instants (for example
// 2026-12-19T07:59:59.999Z). Older servers sent raw PostgreSQL text such as
// "2026-12-19 07:59:59.9999+00", which Hermes and Safari can't parse. Accept
// only the ISO shape so every engine behaves the same, and return null rather
// than raw storage text so callers can hide the line.
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;

// year: false gives the compact "Dec 19" form for dense chart and row labels.
export function readableDate(value: string | null | undefined, { year = true }: { year?: boolean } = {}): string | null {
  if (typeof value !== 'string' || !ISO_INSTANT.test(value)) return null;
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? null
    : date.toLocaleDateString(undefined, year ? { month: 'short', day: 'numeric', year: 'numeric' } : { month: 'short', day: 'numeric' });
}

// Daily finishes are Pacific calendar dates (YYYY-MM-DD), not instants. Same
// rules as readableDay in my-pack-one.mjs.
export function readableDay(value: string | null | undefined, { year = true }: { year?: boolean } = {}): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
  const date = new Date(`${value}T12:00:00Z`);
  if (Number.isNaN(date.valueOf()) || date.toISOString().slice(0, 10) !== value) return '';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });
}
