export const EMA_PERIOD = 9;
export const BAR_MS = 3 * 60 * 1000;
export const SESSION_OPEN_MINUTES = 9 * 60 + 30;
export const SESSION_CLOSE_MINUTES = 16 * 60;

const etPartsFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  weekday: 'short',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/** Calendar and clock fields for a timestamp in New York (the US market clock). */
export function etParts(ts) {
  const fields = {};
  for (const part of etPartsFormatter.formatToParts(new Date(ts))) {
    if (part.type !== 'literal') fields[part.type] = part.value;
  }
  const hour = Number(fields.hour) % 24;
  const minute = Number(fields.minute);
  return {
    weekday: fields.weekday,
    day: `${fields.year}-${fields.month}-${fields.day}`,
    hour,
    minute,
    second: Number(fields.second),
    minutes: hour * 60 + minute,
  };
}

export function etDay(ts) {
  return etParts(ts).day;
}

function isWeekday(part) {
  return part !== 'Sat' && part !== 'Sun';
}

/** Regular US session: Monday-Friday, 09:30-16:00 New York time. Exchange holidays are not checked. */
export function isRegularSession(ts) {
  const p = etParts(ts);
  return isWeekday(p.weekday) && p.minutes >= SESSION_OPEN_MINUTES && p.minutes < SESSION_CLOSE_MINUTES;
}

export function isMarketOpen(now = Date.now()) {
  return isRegularSession(now);
}

export function formatEtClock(ts, withSeconds = true) {
  const p = etParts(ts);
  const hh = String(p.hour).padStart(2, '0');
  const mm = String(p.minute).padStart(2, '0');
  const base = `${hh}:${mm}`;
  return withSeconds ? `${base}:${String(p.second).padStart(2, '0')} ET` : `${base} ET`;
}

/**
 * EMA on the bar closes. The first value is seeded with a simple average of the
 * first `period` closes, then each later close uses the standard smoothing factor.
 */
export function calcEmaSeries(closes, period = EMA_PERIOD) {
  const out = new Array(closes.length).fill(null);
  if (closes.length < period) return out;

  let seed = 0;
  for (let i = 0; i < period; i += 1) seed += closes[i];
  let ema = seed / period;
  out[period - 1] = ema;

  const k = 2 / (period + 1);
  for (let i = period; i < closes.length; i += 1) {
    ema = closes[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

/** Running session VWAP, using typical price (H+L+C)/3. It resets on each New York calendar day. */
export function calcVwapSeries(bars) {
  const out = new Array(bars.length).fill(null);
  let day = null;
  let cumulativePV = 0;
  let cumulativeVolume = 0;
  let lastTypical = null;

  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i];
    const barDay = etDay(bar.t);
    if (barDay !== day) {
      day = barDay;
      cumulativePV = 0;
      cumulativeVolume = 0;
    }
    const typical = (bar.h + bar.l + bar.c) / 3;
    lastTypical = typical;
    if (bar.v > 0) {
      cumulativePV += typical * bar.v;
      cumulativeVolume += bar.v;
    }
    out[i] = cumulativeVolume > 0 ? cumulativePV / cumulativeVolume : lastTypical;
  }
  return out;
}

/** Last regular-session close (4:00 PM bar, after-hours left out) from the
 *  most recent earlier New York calendar day, or null when there is none. */
export function previousSessionClose(bars) {
  if (!bars.length) return null;
  const lastDay = etDay(bars[bars.length - 1].t);
  let foundDay = null;
  let regularClose = null;
  let fallbackClose = null;
  for (let i = bars.length - 2; i >= 0; i -= 1) {
    const day = etDay(bars[i].t);
    if (day === lastDay) continue;
    if (foundDay === null) foundDay = day;
    if (day !== foundDay) break;
    if (fallbackClose === null) fallbackClose = bars[i].c;
    const clock = etParts(bars[i].t);
    if (clock.minutes >= 570 && clock.minutes < 960) {
      regularClose = bars[i].c;
      break;
    }
  }
  return regularClose ?? fallbackClose;
}

/** EMA 9 and session VWAP for the latest bar, plus the full aligned series for charting. */
export function calcMetrics(bars, prevCloseOverride = null) {
  if (!bars || bars.length === 0) return null;
  const closes = bars.map((bar) => bar.c);
  const emaSeries = calcEmaSeries(closes, EMA_PERIOD);
  const vwapSeries = calcVwapSeries(bars);
  const lastIndex = bars.length - 1;
  const ema = emaSeries[lastIndex];
  const vwap = vwapSeries[lastIndex];
  const price = closes[lastIndex];
  const spread = ema === null ? null : ema - vwap;
  const spreadPct = spread === null || !vwap ? null : (spread / vwap) * 100;
  const side = ema === null || ema === vwap ? 0 : ema > vwap ? 1 : -1;
  // prevCloseOverride keeps the earlier session close when the bar window grows
  // past the previous day, so the daily change stays correct all session.
  const prevClose = Number.isFinite(prevCloseOverride) ? prevCloseOverride : previousSessionClose(bars);

  return {
    price,
    prevClose,
    changePct: prevClose ? ((price - prevClose) / prevClose) * 100 : null,
    ema,
    vwap,
    spread,
    spreadPct,
    side,
    emaSeries,
    vwapSeries,
    lastBarTime: bars[lastIndex].t,
  };
}

/** A side change between two scans is a cross. Equality (0) and an unknown first scan never alert. */
export function detectCross(previousSide, currentSide) {
  if (previousSide === -1 && currentSide === 1) return 'bullish';
  if (previousSide === 1 && currentSide === -1) return 'bearish';
  return null;
}
