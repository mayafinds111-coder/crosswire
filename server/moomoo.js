import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { calcMetrics, etParts, previousSessionClose } from './indicators.js';
import { MAX_BARS } from './market.js';

/**
 * moomoo OpenAPI client. Uses the AppKey signature method (Ed25519 or RSA-SHA256).
 * Docs: https://open.moomoo.com/api/overview/getting-started
 */
export const MOOMOO_HOST = 'https://webapi.moomoo.com';

function envValue(env, pattern) {
  for (const key of Object.keys(env || {})) {
    if (pattern.test(key) && typeof env[key] === 'string' && env[key].trim()) return env[key].trim();
  }
  return null;
}

/** Read moomoo credentials from the environment. Names are matched without case. */
export function moomooCredsFromEnv(env = process.env) {
  const appKey = envValue(env, /^moomoo_app_key$/i);
  const privateKey = envValue(env, /^moomoo_private_key$/i);
  if (!appKey || !privateKey) return null;
  return { appKey, privateKey, feed: 'moomoo', source: 'env' };
}

/**
 * Load the private key. The phone text fields can change the fixed PKCS#8 header
 * case or drop line breaks, so the key body is re-wrapped before loading.
 */
export function loadPrivateKey(raw) {
  if (typeof raw !== 'string' || !raw.trim()) throw new Error('The moomoo private key is empty.');
  let text = raw.trim();
  const begin = text.toLowerCase().indexOf('begin private key');
  const end = text.toLowerCase().indexOf('end private key');
  if (begin === -1 || end === -1 || end <= begin) {
    // Maybe only base64 was pasted.
    text = `-----BEGIN PRIVATE KEY-----\n${text.replace(/[^A-Za-z0-9+/=]/g, '')}\n-----END PRIVATE KEY-----`;
  }
  const body = text.slice(begin + 'begin private key'.length, end).replace(/[^A-Za-z0-9+/=]/g, '');
  const algorithms = ['ed25519', 'rsa'];
  const candidates = [];
  if (body.startsWith('MC4CAQA')) candidates.push('MC4CAQAwBQYDK2VwBCIEI' + body.slice(21));
  candidates.push(body);
  let lastError = null;
  for (const candidate of candidates) {
    const der = Buffer.from(candidate, 'base64');
    for (const type of ['pkcs8', 'spki']) {
      try {
        const key = crypto.createPrivateKey({ key: der, format: 'der', type });
        if (algorithms.includes(key.asymmetricKeyType)) return key;
      } catch (error) {
        lastError = error;
      }
    }
  }
  throw new Error(`Could not read the moomoo private key. ${lastError?.message || ''}`.trim());
}

export class MoomooClient {
  constructor({ appKey, privateKey, host = MOOMOO_HOST }) {
    this.appKey = appKey;
    this.key = privateKey instanceof crypto.KeyObject ? privateKey : loadPrivateKey(privateKey);
    this.host = host;
  }

  _headers(method, path, query, bodyText) {
    const timestamp = Date.now().toString();
    const nonce = crypto.randomBytes(8).toString('hex');
    const bodyHash = bodyText ? crypto.createHash('sha256').update(bodyText).digest('hex') : '';
    const signing = [timestamp, method, path, query, bodyHash].join('\n');
    const signature =
      this.key.asymmetricKeyType === 'ed25519'
        ? crypto.sign(null, Buffer.from(signing), this.key)
        : crypto.sign('sha256', Buffer.from(signing), { key: this.key, padding: crypto.constants.RSA_PKCS1_PADDING });
    const headers = {
      Accept: 'application/json',
      'X-Api-Key': this.appKey,
      'X-Timestamp': timestamp,
      'X-Nonce': nonce,
      Authorization: signature.toString('base64'),
    };
    if (bodyText) headers['Content-Type'] = 'application/json';
    return headers;
  }

  async request(method, path, { query = '', body = null, timeoutMs = 15000 } = {}) {
    const bodyText = body === null ? '' : JSON.stringify(body);
    let response;
    try {
      response = await fetch(`${this.host}${path}${query ? `?${query}` : ''}`, {
        method,
        headers: this._headers(method, path, query, bodyText),
        body: bodyText || undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
      throw new Error(timedOut ? 'The moomoo request timed out.' : 'Could not reach moomoo.');
    }
    let data = null;
    try {
      data = await response.json();
    } catch {
      // Non-JSON error body.
    }
    if (!response.ok || (data && data.ret_code !== 0 && data.ret_code !== undefined)) {
      const message = data?.ret_msg || data?.error?.message || `HTTP ${response.status}`;
      throw new Error(`moomoo: ${message}`);
    }
    return data?.data ?? data;
  }

  /** Historical 3-minute bars from the same feed as the moomoo app (ktype 10, with extended hours). */
  async historyKline(symbol, { start, end, ktype = '10', extendedTime = '1' }) {
    const path = `/api/v1.0/quote/US.${encodeURIComponent(symbol)}/history-kline`;
    const query = `ktype=${ktype}&start=${start}&end=${end}&extended_time=${extendedTime}`;
    const data = await this.request('GET', path, { query });
    const rows = Array.isArray(data?.kline_list) ? data.kline_list : [];
    return rows
      .map((row) => ({
        t: Number(row.time_key),
        o: Number(row.open),
        h: Number(row.high),
        l: Number(row.low),
        c: Number(row.close),
        v: Number.isFinite(Number(row.volume)) && Number(row.volume) > 0 ? Number(row.volume) : 0,
      }))
      .filter((bar) => [bar.t, bar.o, bar.h, bar.l, bar.c].every(Number.isFinite))
      .sort((a, b) => a.t - b.t);
  }

  async stockQuotes(symbols) {
    const data = await this.request('POST', '/api/v1.0/quote/stock-quote', {
      body: { code_list: symbols.map((symbol) => `US.${symbol}`) },
    });
    return Array.isArray(data?.quote_list) ? data.quote_list : [];
  }
}

function etDayString(ts) {
  return etParts(ts).day;
}

/**
 * Live market data from moomoo. It loads 3-minute bars (with premarket and
 * after-hours, like the moomoo 3-minute chart) for warm-up, then polls the
 * real-time quote for each symbol and emits regular-session trades.
 */
export class MoomooProvider extends EventEmitter {
  constructor({ appKey, privateKey, pollMs = 5000, client = null }) {
    super();
    this.feed = 'moomoo';
    this.client = client || new MoomooClient({ appKey, privateKey });
    this.pollMs = pollMs;
    this.symbols = [];
    this.stopped = true;
    this.timer = null;
    this.lastDayVolume = new Map();
    this.lastTradeTime = new Map();
  }

  async _fetchSeeds(symbols) {
    const seeds = {};
    if (!symbols.length) return seeds;
    const now = Date.now();
    const day = new Date(now);
    const start = etDayString(now - 2 * 24 * 60 * 60 * 1000);
    // End is exclusive for minute bars; add one day to include today.
    const endDay = new Date(day.getTime() + 24 * 60 * 60 * 1000);
    const end = etDayString(endDay.getTime());
    let total = 0;
    for (const symbol of symbols) {
      const bars = await this.client.historyKline(symbol, { start, end });
      total += bars.length;
      seeds[symbol] = { bars: bars.slice(-MAX_BARS), prevClose: previousSessionClose(bars) };
    }
    if (!total) throw new Error('moomoo returned no 3-minute bars for these symbols.');
    return seeds;
  }

  async start(symbols) {
    this.stopped = false;
    this.symbols = [...symbols];
    this.emit('status', { connected: false, message: 'Connecting to moomoo…' });
    const seeds = await this._fetchSeeds(this.symbols);
    if (this.stopped) return seeds;
    this.emit('status', { connected: true, message: 'Live · moomoo' });
    this._schedulePoll(300);
    return seeds;
  }

  async setSymbols(symbols) {
    const previous = new Set(this.symbols);
    const added = symbols.filter((symbol) => !previous.has(symbol));
    this.symbols = [...symbols];
    return added.length ? this._fetchSeeds(added) : {};
  }

  _schedulePoll(delay = this.pollMs) {
    if (this.stopped || this.timer) return;
    this.timer = setTimeout(async () => {
      this.timer = null;
      try {
        await this._poll();
        this.emit('status', { connected: true, message: 'Live · moomoo' });
      } catch (error) {
        this.emit('status', { connected: true, message: `Live · moomoo (last update failed: ${error?.message || 'error'})` });
      }
      this._schedulePoll();
    }, delay);
    if (this.timer.unref) this.timer.unref();
  }

  async _poll() {
    if (this.stopped || !this.symbols.length) return;
    const quotes = await this.client.stockQuotes(this.symbols);
    for (const quote of quotes) {
      const symbol = String(quote.code || '').replace(/^US\./, '');
      if (!this.symbols.includes(symbol)) continue;
      const price = Number(quote.last_price);
      const timestamp = Number(quote.data_time);
      if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(timestamp) || timestamp <= 0) continue;
      const clock = etParts(timestamp);
      if (clock.minutes < 570 || clock.minutes >= 960) continue; // live trades: regular session only
      const dayVolume = Number.isFinite(Number(quote.volume)) ? Number(quote.volume) : 0;
      const key = `${clock.day}:${symbol}`;
      const previous = this.lastDayVolume.get(key);
      const size = previous === undefined ? 0 : Math.max(0, dayVolume - previous);
      this.lastDayVolume.set(key, dayVolume);
      const lastTime = this.lastTradeTime.get(symbol) || 0;
      if (timestamp < lastTime) continue;
      if (timestamp === lastTime && previous !== undefined && size === 0) continue;
      this.lastTradeTime.set(symbol, timestamp);
      this.emit('trade', { symbol, price, size, timestamp });
    }
  }

  async stop() {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.symbols = [];
  }
}

/** Small helper for tests and diagnostics. */
export function moomooSide(bars) {
  const metrics = calcMetrics(bars);
  return metrics ? metrics.side : 0;
}
