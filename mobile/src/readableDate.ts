// Profile timestamps arrive as ISO 8601 instants (for example
// 2026-12-19T07:59:59.999Z). Older servers sent raw PostgreSQL text such as
// "2026-12-19 07:59:59.9999+00", which Hermes and Safari can't parse. Accept
// only the ISO shape so every engine behaves the same, and return null rather
// than raw storage text so callers can hide the line.
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;

export function readableDate(value: string | null | undefined): string | null {
  if (typeof value !== 'string' || !ISO_INSTANT.test(value)) return null;
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? null
    : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}
