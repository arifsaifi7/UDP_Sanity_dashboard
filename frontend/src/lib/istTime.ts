const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

export function formatIst(value: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  }).formatToParts(value);
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value || '';
  const ms = String(value.getUTCMilliseconds()).padStart(3, '0');
  const hour = pick('hour').padStart(2, '0');
  return `${pick('day')}-${pick('month').toUpperCase()}-${pick('year').slice(-2)} ${hour}.${pick('minute')}.${pick('second')}.${ms} ${pick('dayPeriod').toUpperCase()}`;
}

export function displayValue(value: unknown): string {
  if (value == null) return '';
  if (value instanceof Date && !Number.isNaN(value.getTime())) return formatIst(value);
  if (typeof value === 'string' && ISO_UTC.test(value)) {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return formatIst(date);
  }
  return String(value);
}
