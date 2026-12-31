import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { BAR_MS, isRegularSession, previousSessionClose } from './indicators.js';
import { MAX_BARS, SYMBOL_INFO } from './market.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const FEEDS = new Set(['iex', 'sip', 'delayed_sip', 'otc']);

function gaussian(random) {
  let u = 0;
  let v = 0;
  while (u === 0) u = random();
  while (v === 0) v = random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function roundPrice(value) {
  return Math.round(value * 100) / 100;
}

function demoBase(symbol) {
  if (SYMBOL_INFO[symbol]?.base) return SYMBOL_INFO[symbol].base;
  let hash = 0;
  for (let i = 0; i < symbol.length; i += 1) hash = (hash * 31 + symbol.charCodeAt(i)) >>> 0;
  return 25 + (hash % 375) + 0.4;
}

function stepPrice(series, random) {
  series.ticksLeft -= 1;
  if (series.ticksLeft <= 0) {
    // Most regimes flip direction so the demo produces both bullish and bearish crosses.
    series.sign = random() < 0.86 ? -series.sign : series.sign;
    series.ticksLeft = 16 + Math.floor(random() * 26);
  }
  const drift = series.sign * 0.0003;
  const noise = gaussian(random) * 0.00026;
  const reversion = -0.000015 * Math.log(series.price / series.base);
  series.price = Math.max(0.5, series.price * (1 + drift + noise + reversion));
  return roundPrice(series.price);
}

function makeDemoBar(series, t, random, steps) {
  const open = series.price;
  let high = open;
  let low = open;
  let volume = 0;
  for (let i = 0; i < steps; i += 1) {
    const price = stepPrice(series, random);
    if (price > high) high = price;
    if (price < low) low = price;
    volume += 40 + Math.floor(random() * 260);
  }
  return { t, o: open, h: high, l: low, c: series.price, v: volume };
}

function createDemoSeries(symbol, random, now = Date.now()) {
  const base = demoBase(symbol);
  const nowBucket = Math.floor(now / BAR_MS) * BAR_MS;
  const series = {
    base,
    price: base * (1 + (random() - 0.5) * 0.08),
    sign: random() < 0.5 ? 1 : -1,
    ticksLeft: 20 + Math.floor(random() * 35),
  };

  // Prior "session" is placed three calendar days back so it can never share a New York date with today's bars.
  const priorStart = nowBucket - 3 * DAY_MS - 26 * BAR_MS;
  const priorBars = [];
  for (let i = 0; i < 26; i += 1) priorBars.push(makeDemoBar(series, priorStart + i * BAR_MS, random, 10));
  const prevClose = priorBars[priorBars.length - 1].c;

  series.price = roundPrice(prevClose * (1 + (random() - 0.5) * 0.004));
  series.ticksLeft = 3 + Math.floor(random() * 14);
  const currentBars = [];
  const currentStart = nowBucket - 23 * BAR_MS;
  for (let i = 0; i < 24; i += 1) {
    currentBars.push(makeDemoBar(series, currentStart + i * BAR_MS, random, i === 23 ? 6 : 10));
  }

  return { bars: [...priorBars, ...currentBars], prevClose, series };
}

/**
 * Simulated market feed. It uses the same trade-update path as the live feed so the
 * screener, charts, alerts and Discord delivery can be exercised without API keys.
 * Every generated bar is clearly labelled as demo data in the UI.
 */
export class DemoProvider extends EventEmitter {
  constructor({ tickMs = 750, random = Math.random } = {}) {
    super();
    this.tickMs = tickMs;
    this.random = random;
    this.symbols = [];
    this.series = new Map();
    this.ticker = null;
    this.stopped = true;
  }

  async start(symbols) {
    this.stopped = false;
    this.symbols = [...symbols];
    this.series = new Map();
    const seeds = {};
    const now = Date.now();
    for (const symbol of this.symbols) {
      const generated = createDemoSeries(symbol, this.random, now);
      this.series.set(symbol, generated.series);
      seeds[symbol] = { bars: generated.bars, prevClose: generated.prevClose };
    }
    if (!this.ticker) this.ticker = setInterval(() => this.tick(), this.tickMs);
    return seeds;
  }

  async setSymbols(symbols) {
    this.symbols = [...symbols];
    const seeds = {};
    const now = Date.now();
    for (const symbol of this.symbols) {
      if (this.series.has(symbol)) continue;
      const generated = createDemoSeries(symbol, this.random, now);
      this.series.set(symbol, generated.series);
      seeds[symbol] = { bars: generated.bars, prevClose: generated.prevClose };
    }
    for (const symbol of [...this.series.keys()]) {
      if (!this.symbols.includes(symbol)) this.series.delete(symbol);
    }
    return seeds;
  }

  tick() {
    if (this.stopped) return;
    const now = Date.now();
    for (const symbol of this.symbols) {
      const series = this.series.get(symbol);
      if (!series) continue;
      const price = stepPrice(series, this.random);
      const size = 25 + Math.floor(this.random() * 280);
      this.emit('trade', { symbol, price, size, timestamp: now });
    }
  }

  async stop() {
    this.stopped = true;
    if (this.ticker) {
      clearInterval(this.ticker);
      this.ticker = null;
    }
    this.symbols = [];
    this.series.clear();
  }
}

/**
 * Live market data from Alpaca. It loads recent 3-minute bars for warm-up,
 * then builds the live 3-minute bars from the trade stream.
 * The free IEX feed is the default; it is real-time but not consolidated market data.
 */
export class AlpacaProvider extends EventEmitter {
  constructor({ keyId, secretKey, feed = 'iex', dataBaseUrl, streamBaseUrl, WebSocketImpl = WebSocket }) {
    super();
    this.keyId = keyId;
    this.secretKey = secretKey;
    this.feed = FEEDS.has(feed) ? feed : 'iex';
    this.dataBaseUrl = (dataBaseUrl || process.env.ALPACA_DATA_URL || 'https://data.alpaca.markets').replace(/\/+$/, '');
    this.streamBaseUrl = (streamBaseUrl || process.env.ALPACA_STREAM_URL || 'wss://stream.data.alpaca.markets').replace(/\/+$/, '');
    this.WebSocketImpl = WebSocketImpl;
    this.symbols = [];
    this.ws = null;
    this.authenticated = false;
    this.stopped = true;
    this.fatal = false;
    this.reconnectTimer = null;
    this.reconnectAttempts = 0;
  }

  _headers() {
    return {
      Accept: 'application/json',
      'APCA-API-KEY-ID': this.keyId,
      'APCA-API-SECRET-KEY': this.secretKey,
    };
  }

  _friendlyRestError(status, detail) {
    if (status === 401) return 'Alpaca rejected the API key or secret (HTTP 401).';
    if (status === 403) return 'Alpaca denied market data access (HTTP 403). Check your data subscription.';
    if (status === 429) return 'Alpaca rate limit reached (HTTP 429). Try again shortly.';
    if (status === 400 || status === 422) return `Alpaca rejected the data request${detail ? `: ${detail}` : '.'}`;
    return `Alpaca data request failed (HTTP ${status}).`;
  }

  async _requestBars(params) {
    let response;
    try {
      response = await fetch(`${this.dataBaseUrl}/v2/stocks/bars?${params.toString()}`, {
        headers: this._headers(),
        signal: AbortSignal.timeout(15000),
      });
    } catch (error) {
      const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
      throw new Error(timedOut ? 'The Alpaca data request timed out.' : 'Could not reach Alpaca. Check the server network connection.');
    }

    if (!response.ok) {
      let detail = '';
      try {
        const body = await response.json();
        if (body && typeof body.message === 'string') detail = body.message;
      } catch {
        // Ignore a non-JSON error body.
      }
      throw new Error(this._friendlyRestError(response.status, detail));
    }
    return response;
  }

  async _fetchSeeds(symbols) {
    const seeds = {};
    if (!symbols.length) return seeds;

    const start = new Date(Date.now() - 8 * DAY_MS).toISOString();
    const collectedBySymbol = new Map();
    let cursor = 0;

    // One request per symbol keeps each response below the 1,000-bar page limit, so the
    // most recent sessions are never cut off when the watchlist has many symbols.
    const worker = async () => {
      while (cursor < symbols.length) {
        const symbol = symbols[cursor];
        cursor += 1;
        const collected = [];
        let pageToken = null;
        let pages = 0;
        do {
          const params = new URLSearchParams({
            symbols: symbol,
            timeframe: '3Min',
            start,
            limit: '1000',
            adjustment: 'split',
            feed: this.feed,
            sort: 'asc',
          });
          if (pageToken) params.set('page_token', pageToken);
          const response = await this._requestBars(params);
          const body = await response.json();
          const list = body?.bars?.[symbol];
          if (Array.isArray(list)) collected.push(...list);
          pageToken = body?.next_page_token || null;
          pages += 1;
        } while (pageToken && pages < 4);
        collectedBySymbol.set(symbol, collected);
      }
    };

    await Promise.all(Array.from({ length: Math.min(4, symbols.length) }, () => worker()));

    let totalBars = 0;
    for (const symbol of symbols) {
      const unique = new Map();
      for (const raw of collectedBySymbol.get(symbol) || []) {
        const t = Date.parse(raw?.t);
        const o = Number(raw?.o);
        const h = Number(raw?.h);
        const l = Number(raw?.l);
        const c = Number(raw?.c);
        const v = Number(raw?.v);
        if (!Number.isFinite(t) || ![o, h, l, c].every(Number.isFinite)) continue;
        if (!isRegularSession(t)) continue;
        unique.set(t, { t, o, h, l, c, v: Number.isFinite(v) ? v : 0 });
      }
      const bars = [...unique.values()].sort((a, b) => a.t - b.t).slice(-MAX_BARS);
      totalBars += bars.length;
      seeds[symbol] = { bars, prevClose: previousSessionClose(bars) };
    }

    if (totalBars === 0) {
      throw new Error('Alpaca returned no 3-minute bars for these symbols. Check the tickers and your data subscription.');
    }
    return seeds;
  }

  async start(symbols) {
    this.stopped = false;
    this.fatal = false;
    this.symbols = [...symbols];
    const seeds = await this._fetchSeeds(this.symbols);
    if (this.stopped) return seeds;
    this._openSocket();
    return seeds;
  }

  async setSymbols(symbols) {
    const previous = new Set(this.symbols);
    const next = [...symbols];
    const nextSet = new Set(next);
    const added = next.filter((symbol) => !previous.has(symbol));
    const removed = [...previous].filter((symbol) => !nextSet.has(symbol));
    const seeds = added.length ? await this._fetchSeeds(added) : {};
    this.symbols = next;
    if (this.ws && this.authenticated) {
      if (removed.length) this._send({ action: 'unsubscribe', trades: removed });
      if (added.length) this._send({ action: 'subscribe', trades: added });
    }
    return seeds;
  }

  _send(payload) {
    if (!this.ws) return;
    try {
      this.ws.send(JSON.stringify(payload));
    } catch {
      // The close handler will reconnect if the socket has gone away.
    }
  }

  _openSocket() {
    if (this.stopped) return;
    this.authenticated = false;
    this.emit('status', { connected: false, message: `Connecting to Alpaca (${this.feed.toUpperCase()})…` });

    let ws;
    try {
      ws = new this.WebSocketImpl(`${this.streamBaseUrl}/v2/${this.feed}`);
    } catch (error) {
      const message = 'Could not open the Alpaca live stream.';
      this.emit('status', { connected: false, message, error: message, fatal: true });
      return;
    }
    this.ws = ws;

    ws.on('open', () => {
      if (this.ws !== ws || this.stopped) return;
      this._send({ action: 'auth', key: this.keyId, secret: this.secretKey });
    });

    ws.on('message', (raw) => {
      if (this.ws !== ws || this.stopped) return;
      this._onMessage(raw);
    });

    ws.on('error', () => {
      // A close event follows, and the close handler decides whether to reconnect.
    });

    ws.on('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.authenticated = false;
      if (this.stopped || this.fatal) return;
      this._scheduleReconnect();
    });
  }

  _scheduleReconnect() {
    if (this.stopped || this.reconnectTimer) return;
    this.reconnectAttempts += 1;
    if (this.reconnectAttempts > 6) {
      const message = 'Lost connection to Alpaca and could not reconnect.';
      this.emit('status', { connected: false, message, error: message, fatal: true });
      return;
    }
    const delay = Math.min(1000 * 2 ** (this.reconnectAttempts - 1), 15000);
    this.emit('status', {
      connected: false,
      message: `Live stream disconnected. Reconnecting in ${Math.round(delay / 1000)}s…`,
    });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this._openSocket();
    }, delay);
  }

  _onMessage(raw) {
    let messages;
    try {
      messages = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!Array.isArray(messages)) messages = [messages];

    for (const msg of messages) {
      if (!msg || typeof msg !== 'object') continue;

      if (msg.T === 'success' && msg.msg === 'authenticated') {
        this.authenticated = true;
        this.reconnectAttempts = 0;
        if (this.symbols.length) this._send({ action: 'subscribe', trades: this.symbols });
        this.emit('status', { connected: true, message: `Live · Alpaca ${this.feed.toUpperCase()}` });
        continue;
      }

      if (msg.T === 'subscription') {
        this.emit('status', { connected: true, message: `Live · Alpaca ${this.feed.toUpperCase()}` });
        continue;
      }

      if (msg.T === 'error') {
        const text = typeof msg.msg === 'string' && msg.msg ? msg.msg : 'Alpaca returned an error.';
        const code = Number(msg.code);
        const fatal = !this.authenticated || [401, 402, 403].includes(code);
        if (fatal) {
          this.fatal = true;
          this.emit('status', { connected: false, message: text, error: text, fatal: true });
          if (this.ws) {
            try {
              this.ws.close();
            } catch {
              // Ignore a socket that is already closing.
            }
          }
        } else {
          this.emit('status', { connected: true, message: `Alpaca notice: ${text}` });
        }
        continue;
      }

      if (msg.T === 't') {
        const price = Number(msg.p);
        const size = Number(msg.s);
        const timestamp = Date.parse(msg.t);
        if (
          this.symbols.includes(msg.S) &&
          Number.isFinite(price) &&
          price > 0 &&
          Number.isFinite(timestamp) &&
          isRegularSession(timestamp)
        ) {
          this.emit('trade', {
            symbol: msg.S,
            price,
            size: Number.isFinite(size) ? size : 0,
            timestamp,
          });
        }
      }
    }
  }

  async stop() {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const ws = this.ws;
    this.ws = null;
    this.authenticated = false;
    if (ws) {
      try {
        ws.removeAllListeners();
        ws.on('error', () => {});
        ws.terminate();
      } catch {
        // The socket is already closed.
      }
    }
    this.symbols = [];
  }
}
