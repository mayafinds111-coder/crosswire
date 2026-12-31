const usd = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const clockFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

const dateFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  month: 'short',
  day: 'numeric',
});

const longDateFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  weekday: 'short',
  month: 'short',
  day: 'numeric',
});

const dayKeyFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function partsFor(formatter, ts) {
  const fields = {};
  for (const part of formatter.formatToParts(new Date(ts))) {
    if (part.type !== 'literal') fields[part.type] = part.value;
  }
  return fields;
}

export function money(value) {
  return Number.isFinite(value) ? usd.format(value) : '—';
}

export function signedMoney(value) {
  if (!Number.isFinite(value)) return '—';
  const sign = value > 0 ? '+' : value < 0 ? '−' : '';
  return `${sign}$${Math.abs(value).toFixed(2)}`;
}

export function signedPct(value, digits = 2) {
  if (!Number.isFinite(value)) return '—';
  const sign = value > 0 ? '+' : value < 0 ? '−' : '';
  return `${sign}${Math.abs(value).toFixed(digits)}%`;
}

export function etClock(ts, withSeconds = true) {
  if (!Number.isFinite(ts)) return '—';
  const p = partsFor(clockFmt, ts);
  const hour = String(Number(p.hour) % 24).padStart(2, '0');
  return `${hour}:${p.minute}${withSeconds ? `:${p.second}` : ''} ET`;
}

export function etShort(ts) {
  return etClock(ts, false);
}

export function etTimeNoZone(ts) {
  if (!Number.isFinite(ts)) return '—';
  const p = partsFor(clockFmt, ts);
  const hour = String(Number(p.hour) % 24).padStart(2, '0');
  return `${hour}:${p.minute}`;
}

export function etDate(ts) {
  return Number.isFinite(ts) ? dateFmt.format(new Date(ts)) : '—';
}

export function etLongDate(ts) {
  return Number.isFinite(ts) ? longDateFmt.format(new Date(ts)) : '—';
}

export function etDayKey(ts) {
  const p = partsFor(dayKeyFmt, ts);
  return `${p.year}-${p.month}-${p.day}`;
}

export function relativeTime(ts, now) {
  if (!Number.isFinite(ts)) return '—';
  const seconds = Math.max(0, Math.floor((now - ts) / 1000));
  if (seconds < 5) return 'just now';
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}
