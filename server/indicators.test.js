import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BAR_MS,
  calcEmaSeries,
  calcMetrics,
  calcVwapSeries,
  detectCross,
  etDay,
  isRegularSession,
  previousSessionClose,
} from './indicators.js';

const bar = (t, c, v = 100, h = c + 0.5, l = c - 0.5) => ({ t, o: c, h, l, c, v });

test('EMA 9 seeds with the first simple average and then smooths', () => {
  const ema = calcEmaSeries([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(ema[7], null);
  assert.equal(ema[8], 5);
  assert.equal(ema[9], 6);
  assert.equal(calcEmaSeries([1, 2, 3])[2], null);
});

test('VWAP uses typical price and volume, and resets on a new New York day', () => {
  // 2026-06-01 14:00 UTC = 10:00 ET; 2026-06-02 14:00 UTC = next session.
  const day1 = Date.UTC(2026, 5, 1, 14, 0);
  const day2 = Date.UTC(2026, 5, 2, 14, 0);
  const bars = [
    { t: day1, o: 10, h: 11, l: 9, c: 10, v: 100 }, // typical 10
    { t: day1 + BAR_MS, o: 10, h: 13, l: 11, c: 12, v: 300 }, // typical 12
    { t: day2, o: 20, h: 22, l: 18, c: 20, v: 50 }, // typical 20
  ];
  const vwap = calcVwapSeries(bars);
  assert.equal(vwap[0], 10);
  assert.equal(vwap[1], 11.5);
  assert.equal(vwap[2], 20);
});

test('previous close comes from the last bar of an earlier session', () => {
  const day1 = Date.UTC(2026, 5, 1, 14, 0);
  const day2 = Date.UTC(2026, 5, 2, 14, 0);
  const bars = [bar(day1, 100), bar(day1 + BAR_MS, 101), bar(day2, 103), bar(day2 + BAR_MS, 104)];
  assert.equal(previousSessionClose(bars), 101);
  assert.notEqual(etDay(day1), etDay(day2));
});

test('cross detection needs a real side change', () => {
  assert.equal(detectCross(-1, 1), 'bullish');
  assert.equal(detectCross(1, -1), 'bearish');
  assert.equal(detectCross(1, 1), null);
  assert.equal(detectCross(-1, -1), null);
  assert.equal(detectCross(undefined, 1), null);
  assert.equal(detectCross(1, 0), null);
  assert.equal(detectCross(0, -1), null);
});

test('calcMetrics reports EMA, VWAP, spread and session change', () => {
  const day1 = Date.UTC(2026, 5, 1, 14, 0);
  const day2 = Date.UTC(2026, 5, 2, 14, 0);
  const bars = [];
  for (let i = 0; i < 9; i += 1) bars.push(bar(day1 + i * BAR_MS, 100 + i * 0.1, 200));
  for (let i = 0; i < 12; i += 1) bars.push(bar(day2 + i * BAR_MS, 102 + i * 0.5, 100));
  const m = calcMetrics(bars);
  assert.equal(m.price, 107.5);
  assert.equal(m.prevClose, 100.8);
  assert.ok(Math.abs(m.changePct - ((107.5 - 100.8) / 100.8) * 100) < 1e-9);
  assert.ok(m.ema > m.vwap);
  assert.equal(m.side, 1);
  assert.ok(m.spread > 0);
  assert.ok(Math.abs(m.spreadPct - (m.spread / m.vwap) * 100) < 1e-9);
});

test('prior close uses the regular 4 PM close, not after-hours, and survives a short window', () => {
  const day1 = Date.UTC(2026, 5, 1, 19, 57); // 3:57 PM ET
  const after = Date.UTC(2026, 5, 1, 20, 30); // 4:30 PM ET after-hours
  const day2 = Date.UTC(2026, 5, 2, 13, 30); // 9:30 AM ET next day
  const bars = [bar(day1, 100, 200), bar(after, 105, 50), bar(day2, 101, 100)];
  assert.equal(previousSessionClose(bars), 100);
  // When the prior day is no longer in the window, the saved close still works.
  const late = [];
  for (let i = 0; i < 20; i += 1) late.push(bar(day2 + i * 3 * 60000, 101 + i * 0.01, 100));
  assert.equal(previousSessionClose(late), null);
  const m = calcMetrics(late, 100);
  assert.equal(m.prevClose, 100);
  assert.ok(m.changePct > 0);
});

test('regular session filter uses New York hours and weekdays', () => {
  // 2026-06-01 is a Monday. 13:30 UTC = 09:30 EDT; 20:00 UTC = 16:00 EDT.
  assert.equal(isRegularSession(Date.UTC(2026, 5, 1, 13, 29)), false);
  assert.equal(isRegularSession(Date.UTC(2026, 5, 1, 13, 30)), true);
  assert.equal(isRegularSession(Date.UTC(2026, 5, 1, 19, 59)), true);
  assert.equal(isRegularSession(Date.UTC(2026, 5, 1, 20, 0)), false);
  // Saturday, 2026-06-06
  assert.equal(isRegularSession(Date.UTC(2026, 5, 6, 15, 0)), false);
});
