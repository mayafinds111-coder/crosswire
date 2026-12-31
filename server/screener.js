import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  BAR_MS,
  calcMetrics,
  isMarketOpen,
  isRegularSession,
} from './indicators.js';
import {
  DISCORD_HISTORY_LIMIT,
  buildAlertPayload,
  buildTestPayload,
  deleteDiscordMessage,
  deliverToDiscord,
  isDiscordWebhookUrl,
  maskWebhook,
} from './discord.js';
import {
  CHART_BARS,
  DEFAULT_WATCHLIST,
  MARKET_INDEXES,
  MAX_ALERTS,
  MAX_BARS,
  MAX_SYMBOLS,
  normalizeSymbol,
  symbolName,
  withMarketSymbols,
} from './market.js';
import { AlpacaProvider, DemoProvider } from './providers.js';

const LIVE_RETRY_MS = 30000;

// Fake-out filter 1: EMA 9 must pass VWAP by this share of the price before an
// alert goes out (0.15%). The app uses the free IEX data feed, so small gaps near
// the line can be noise from the feed and not a real cross on the broker chart.
const CROSS_GAP_PCT = 0.0015;
// Fake-out filter 2: EMA 9 must stay on the new side of VWAP this long before an
// alert goes out.
const CROSS_HOLD_MS = 60000;

// Fake-out filter: at a cross, the bar being built must run at least at the average
// volume pace of the last VOLUME_LOOKBACK finished bars.
const VOLUME_LOOKBACK = 10;
const VOLUME_CONFIRM_RATIO = 1;
const MIN_ELAPSED_FRACTION = 0.15;

const DEFAULT_CONFIG = {
  discordWebhook: null,
  alpacaKeyId: null,
  alpacaSecret: null,
  watchlist: [...DEFAULT_WATCHLIST],
  discordMessageIds: [],
};

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function cloneAlert(alert) {
  return { ...alert, discord: { ...alert.discord } };
}

function normalizeWatchlist(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  for (const item of input) {
    const symbol = normalizeSymbol(item);
    if (symbol && !out.includes(symbol)) out.push(symbol);
    if (out.length >= MAX_SYMBOLS) break;
  }
  return out;
}

export class Screener {
  constructor({ dataDir, env = process.env, scanIntervalMs = 5000, demoOptions = {} } = {}) {
    this.dataDir = dataDir || path.resolve(process.cwd(), '.data');
    this.configPath = path.join(this.dataDir, 'settings.json');
    this.env = env;
    this.scanIntervalMs = Math.max(1000, Number(scanIntervalMs) || 5000);
    this.demoOptions = demoOptions;

    this.config = { ...DEFAULT_CONFIG, watchlist: [...DEFAULT_WATCHLIST] };
    this.watchlist = [...DEFAULT_WATCHLIST];

    this.bars = new Map();
    this.prevSides = new Map();
    this.lastCross = new Map();
    this.pendingCrosses = new Map();
    this.alerts = [];

    this.provider = null;
    this.mode = 'demo';
    this.dataSource = 'demo';
    this.feed = null;
    this.connected = false;
    this.connectionMessage = 'Starting…';
    this.notice = null;

    this.scanCount = 0;
    this.lastScanAt = null;
    this.nextScanAt = null;
    this.scanTimer = null;

    this.initialized = false;
    this.switching = false;
    this.operationToken = 0;
    this.providerQueue = Promise.resolve();
    this.discordQueue = Promise.resolve();
    this.discordMessageIds = [];
    this.fallbackScheduled = false;
    this.liveRetryTimer = null;
    this.clients = new Set();
  }

  // ---------------------------------------------------------------- settings

  async _loadConfig() {
    try {
      const raw = JSON.parse(await fs.readFile(this.configPath, 'utf8'));
      if (raw && typeof raw === 'object') {
        if (typeof raw.discordWebhook === 'string' && isDiscordWebhookUrl(raw.discordWebhook)) {
          this.config.discordWebhook = raw.discordWebhook.trim();
        }
        if (typeof raw.alpacaKeyId === 'string' && raw.alpacaKeyId.trim()) {
          this.config.alpacaKeyId = raw.alpacaKeyId.trim();
        }
        if (typeof raw.alpacaSecret === 'string' && raw.alpacaSecret.trim()) {
          this.config.alpacaSecret = raw.alpacaSecret.trim();
        }
        const savedWatchlist = normalizeWatchlist(raw.watchlist);
        if (savedWatchlist.length) this.config.watchlist = savedWatchlist;
        if (Array.isArray(raw.discordMessageIds)) {
          this.config.discordMessageIds = raw.discordMessageIds
            .filter((id) => typeof id === 'string' && /^\d+$/.test(id))
            .slice(-DISCORD_HISTORY_LIMIT);
        }
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') console.warn(`[crosswire] Could not read saved settings: ${error.message}`);
    }
    this.watchlist = [...this.config.watchlist];
    this.discordMessageIds = [...this.config.discordMessageIds];
  }

  async _persist() {
    await fs.mkdir(this.dataDir, { recursive: true, mode: 0o700 });
    const temp = `${this.configPath}.${process.pid}.tmp`;
    await fs.writeFile(temp, JSON.stringify(this.config, null, 2), { encoding: 'utf8', mode: 0o600 });
    await fs.rename(temp, this.configPath);
  }

  _envAlpaca() {
    const keyId = this.env.ALPACA_API_KEY || this.env.ALPACA_API_KEY_ID || this.env.APCA_API_KEY_ID;
    const secretKey = this.env.ALPACA_API_SECRET || this.env.ALPACA_SECRET_KEY || this.env.APCA_API_SECRET_KEY;
    if (!keyId || !secretKey) return null;
    return {
      keyId: String(keyId).trim(),
      secretKey: String(secretKey).trim(),
      feed: String(this.env.ALPACA_FEED || 'iex').trim().toLowerCase() || 'iex',
      source: 'env',
    };
  }

  _savedAlpaca() {
    if (!this.config.alpacaKeyId || !this.config.alpacaSecret) return null;
    return {
      keyId: this.config.alpacaKeyId,
      secretKey: this.config.alpacaSecret,
      feed: String(this.env.ALPACA_FEED || 'iex').trim().toLowerCase() || 'iex',
      source: 'ui',
    };
  }

  _effectiveAlpaca() {
    return this._envAlpaca() || this._savedAlpaca();
  }

  _credentialState() {
    const hasEnv = Boolean(this._envAlpaca());
    const hasSaved = Boolean(this._savedAlpaca());
    return { hasEnv, hasSaved, source: hasEnv ? 'env' : hasSaved ? 'ui' : 'demo' };
  }

  _effectiveWebhook() {
    const envUrl = this.env.DISCORD_WEBHOOK_URL;
    if (typeof envUrl === 'string' && isDiscordWebhookUrl(envUrl)) {
      return { url: envUrl.trim(), source: 'env' };
    }
    if (this.config.discordWebhook && isDiscordWebhookUrl(this.config.discordWebhook)) {
      return { url: this.config.discordWebhook, source: 'ui' };
    }
    return null;
  }

  _discordMeta() {
    const effective = this._effectiveWebhook();
    const counts = { sent: 0, failed: 0, pending: 0, disabled: 0 };
    for (const alert of this.alerts) {
      const status = alert.discord?.status;
      if (status && status in counts) counts[status] += 1;
    }
    return {
      configured: Boolean(effective),
      source: effective?.source || null,
      masked: effective ? maskWebhook(effective.url) : null,
      counts,
    };
  }

  // ------------------------------------------------------------- provider setup

  _enqueue(task) {
    const run = this.providerQueue.then(task, task);
    this.providerQueue = run.catch(() => {});
    return run;
  }

  _startScanLoop() {
    if (this.scanTimer) return;
    this.nextScanAt = Date.now() + this.scanIntervalMs;
    this.scanTimer = setInterval(() => {
      this.nextScanAt = Date.now() + this.scanIntervalMs;
      this.scan().catch((error) => console.error('[crosswire] Scan failed:', error));
    }, this.scanIntervalMs);
  }

  async initialize() {
    if (this.initialized) return;
    this.initialized = true;
    await this._loadConfig();

    const creds = this._effectiveAlpaca();
    if (creds) await this._runLiveSwitch(creds, { persist: false });
    else await this._runDemoSwitch();

    this._startScanLoop();
    this._broadcastState();
  }

  _clearLiveRetry() {
    if (this.liveRetryTimer) clearTimeout(this.liveRetryTimer);
    this.liveRetryTimer = null;
  }

  _scheduleLiveRetry() {
    if (this.liveRetryTimer) return;
    if (!this._effectiveAlpaca()) return;
    this.liveRetryTimer = setTimeout(() => {
      this.liveRetryTimer = null;
      this._retryLive().catch((error) => console.error('[crosswire] Live retry failed:', error));
    }, LIVE_RETRY_MS);
    if (this.liveRetryTimer.unref) this.liveRetryTimer.unref();
  }

  async _retryLive() {
    if (this.mode === 'live') return;
    const creds = this._effectiveAlpaca();
    if (!creds) return;
    const result = await this._runLiveSwitch(creds, { persist: false });
    // A failed retry leaves demo data running; try again on the next timer tick.
    if (!result.ok) this._scheduleLiveRetry();
  }

  async _installProvider(provider, { mode, feed, notice = null }) {
    this._clearLiveRetry();
    this.switching = true;
    const token = this.operationToken + 1;
    this.operationToken = token;

    const previous = this.provider;
    this.provider = null;
    if (previous) {
      previous.removeAllListeners();
      try {
        await previous.stop();
      } catch {
        // The old feed is already unusable; keep switching.
      }
    }

    this.prevSides.clear();
    this.lastCross.clear();
    this.pendingCrosses.clear();
    this.alerts = [];
    this.bars.clear();
    this.fallbackScheduled = false;
    this.connected = false;
    this.connectionMessage = mode === 'live' ? 'Connecting to Alpaca…' : 'Starting simulated feed…';
    this._bindProvider(provider, token);

    try {
      const feedSymbols = withMarketSymbols(this.watchlist);
      const seeds = await provider.start(feedSymbols);
      for (const symbol of feedSymbols) {
        const seed = seeds?.[symbol];
        if (seed?.bars?.length) this.bars.set(symbol, seed.bars);
      }
      this.provider = provider;
      this.mode = mode;
      this.feed = feed;
      this.notice = notice;
      if (mode === 'demo') {
        this.connected = true;
        this.connectionMessage = 'Simulated market feed';
      }
    } catch (error) {
      provider.removeAllListeners();
      try {
        await provider.stop();
      } catch {
        // Nothing else to clean up.
      }
      throw error;
    } finally {
      this.switching = false;
    }
  }

  _bindProvider(provider, token) {
    provider.on('trade', (trade) => {
      if (token !== this.operationToken) return;
      this._applyTrade(trade);
    });
    provider.on('status', (status) => {
      if (token !== this.operationToken) return;
      this.connected = Boolean(status.connected);
      this.connectionMessage = status.message || (status.connected ? 'Connected' : 'Disconnected');
      if (status.fatal) this._fallbackFromLive(status.error || status.message || 'Alpaca closed the live stream.');
      else this._broadcastState();
    });
  }

  async _runDemoSwitch() {
    return this._enqueue(async () => {
      this._clearLiveRetry();
      const provider = new DemoProvider(this.demoOptions);
      await this._installProvider(provider, { mode: 'demo', feed: null, notice: null });
      this._primeSides();
      this._broadcastState();
      return { ok: true };
    });
  }

  async _runLiveSwitch(creds, { persist = false } = {}) {
    return this._enqueue(async () => {
      const provider = new AlpacaProvider(creds);
      try {
        await this._installProvider(provider, { mode: 'live', feed: provider.feed, notice: null });
      } catch (error) {
        const message = error?.message || 'The live feed could not start.';
        await this._installProvider(new DemoProvider(this.demoOptions), {
          mode: 'demo',
          feed: null,
          notice: `Live feed unavailable: ${message} Showing simulated data.`,
        });
        this._primeSides();
        this._broadcastState();
        this._scheduleLiveRetry();
        return { ok: false, error: message };
      }

      if (persist) {
        this.config.alpacaKeyId = creds.keyId;
        this.config.alpacaSecret = creds.secretKey;
        try {
          await this._persist();
        } catch (error) {
          this.notice = 'Live feed is active, but the server could not save the keys to disk.';
          console.warn(`[crosswire] Could not save settings: ${error.message}`);
        }
      }

      this._primeSides();
      this._broadcastState();
      return { ok: true };
    });
  }

  _fallbackFromLive(reason) {
    if (this.fallbackScheduled) return;
    this.fallbackScheduled = true;
    this._enqueue(async () => {
      this.fallbackScheduled = false;
      if (this.mode !== 'live') return;
      try {
        await this._installProvider(new DemoProvider(this.demoOptions), {
          mode: 'demo',
          feed: null,
          notice: `Live feed stopped: ${reason} Showing simulated data.`,
        });
        this._primeSides();
        this._broadcastState();
        this._scheduleLiveRetry();
      } catch (error) {
        console.error('[crosswire] Could not start the fallback feed:', error);
      }
    }).catch((error) => console.error('[crosswire] Fallback failed:', error));
  }

  // ------------------------------------------------------------------ scanning

  _primeSides() {
    this.pendingCrosses.clear();
    for (const symbol of this.watchlist) {
      const bars = this.bars.get(symbol);
      if (!bars?.length) {
        this.prevSides.delete(symbol);
        continue;
      }
      const metrics = calcMetrics(bars);
      if (metrics && metrics.side !== 0) this.prevSides.set(symbol, metrics.side);
      else this.prevSides.delete(symbol);
    }
  }

  /**
   * Check one symbol on the live chart, including the 3-minute bar still being built.
   * A new EMA 9 x VWAP cross starts when the lines cross. The alert goes out only
   * after EMA 9 has stayed on the new side for 60 seconds (CROSS_HOLD_MS) with at
   * least a 0.15% gap (CROSS_GAP_PCT), plus the price and volume checks below.
   * If EMA 9 crosses back before that, the pending cross is dropped: a fake-out.
   */
  _evaluateSymbol(symbol, now) {
    if (!this.watchlist.includes(symbol)) return null;
    const bars = this.bars.get(symbol);
    if (!bars?.length) return null;
    const metrics = calcMetrics(bars);
    if (!metrics) return null;

    const previousSide = this.prevSides.get(symbol);
    const side = metrics.side;

    // The first side for a symbol is only a starting point. It gives no alert.
    if (previousSide === undefined) {
      if (side !== 0) this.prevSides.set(symbol, side);
      return null;
    }

    // Lines are on the same side as before: any pending cross is gone (fake-out).
    if (side === 0 || side === previousSide) {
      this.pendingCrosses.delete(symbol);
      return null;
    }

    const direction = side === 1 ? 'bullish' : 'bearish';
    let pending = this.pendingCrosses.get(symbol);
    if (!pending || pending.side !== side) {
      pending = { side, direction, since: now };
      this.pendingCrosses.set(symbol, pending);
      return null;
    }

    // The cross is real only when it holds long enough and the gap is wide enough.
    if (now - pending.since < CROSS_HOLD_MS) return null;
    const gap = Math.abs(metrics.spread);
    const gapNeed = (metrics.vwap || 0) * CROSS_GAP_PCT;
    if (!(gap >= gapNeed)) return null;

    // Only the live Alpaca feed raises alerts. Demo data must never post to Discord
    // or stay in the alert list as if it were a real signal.
    if (this.mode !== 'live') {
      this.prevSides.set(symbol, side);
      this.pendingCrosses.delete(symbol);
      return null;
    }

    // Price and volume must agree too. Until they do, the cross stays pending.
    if (!this._crossConfirmed(bars, metrics, direction, now)) return null;

    this.prevSides.set(symbol, side);
    this.pendingCrosses.delete(symbol);

    const webhook = this._effectiveWebhook();
    const alert = {
      id: randomUUID(),
      symbol,
      name: symbolName(symbol),
      direction,
      price: metrics.price,
      ema: metrics.ema,
      vwap: metrics.vwap,
      spread: metrics.spread,
      spreadPct: metrics.spreadPct,
      at: now,
      barTime: metrics.lastBarTime,
      discord: { status: webhook ? 'pending' : 'disabled' },
    };
    this.lastCross.set(symbol, {
      direction,
      at: now,
      price: metrics.price,
      spreadPct: metrics.spreadPct,
    });
    return alert;
  }

  /**
   * Fake-out filter for a new EMA 9 x VWAP cross:
   *  1. The price must be on the same side of VWAP as the cross.
   *  2. The bar being built must run at or above the average volume pace of the
   *     last 10 finished bars. A cross on quiet volume waits for volume to show up.
   */
  _crossConfirmed(bars, metrics, direction, now) {
    if (!Number.isFinite(metrics.price) || !Number.isFinite(metrics.vwap)) return false;
    if (direction === 'bullish' && metrics.price <= metrics.vwap) return false;
    if (direction === 'bearish' && metrics.price >= metrics.vwap) return false;

    const last = bars[bars.length - 1];
    const prior = bars.slice(Math.max(0, bars.length - 1 - VOLUME_LOOKBACK), bars.length - 1);
    const volumes = prior.map((bar) => bar.v).filter((v) => Number.isFinite(v) && v > 0);
    if (!volumes.length) return true;
    const average = volumes.reduce((sum, v) => sum + v, 0) / volumes.length;
    if (!(average > 0)) return true;

    const elapsed = Math.min(Math.max(now - last.t, 0), BAR_MS);
    const fraction = Math.max(elapsed / BAR_MS, MIN_ELAPSED_FRACTION);
    const barVolume = Number.isFinite(last.v) && last.v > 0 ? last.v : 0;
    const pace = barVolume / fraction;
    return pace >= average * VOLUME_CONFIRM_RATIO;
  }

  _publishAlerts(fresh) {
    if (!fresh.length) return;
    this.alerts = [...fresh, ...this.alerts].slice(0, MAX_ALERTS);
    this._broadcastState();
    this._broadcast('alerts', { alerts: fresh.map(cloneAlert) });
    for (const alert of fresh) this._queueDiscord(alert);
  }

  /** One screen pass. It recomputes EMA 9 and session VWAP for every watched symbol. */
  async scan() {
    if (this.switching) return;

    const now = Date.now();
    const fresh = [];

    for (const symbol of this.watchlist) {
      const alert = this._evaluateSymbol(symbol, now);
      if (alert) fresh.push(alert);
    }

    this.lastScanAt = now;
    this.scanCount += 1;

    if (fresh.length) {
      this._publishAlerts(fresh);
    } else {
      this._broadcastState();
    }
  }

  _applyTrade(trade) {
    const symbol = trade?.symbol;
    const bars = this.bars.get(symbol);
    if (!bars) return;

    const price = Number(trade.price);
    const timestamp = Number(trade.timestamp);
    const size = Number(trade.size);
    if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(timestamp)) return;
    if (this.mode === 'live' && !isRegularSession(timestamp)) return;

    const bucket = Math.floor(timestamp / BAR_MS) * BAR_MS;
    const volume = Number.isFinite(size) && size > 0 ? size : 0;
    const last = bars[bars.length - 1];

    if (!last || bucket > last.t) {
      bars.push({ t: bucket, o: price, h: price, l: price, c: price, v: volume });
      if (bars.length > MAX_BARS) bars.splice(0, bars.length - MAX_BARS);
    } else if (bucket === last.t) {
      // Late trades from an older bucket are ignored so the current bar cannot jump backwards.
      last.c = price;
      if (price > last.h) last.h = price;
      if (price < last.l) last.l = price;
      last.v += volume;
    } else {
      return;
    }

    // Check the cross right after each trade, so the alert leaves at the moment
    // EMA 9 crosses VWAP and not on the next 5-second screen pass. Market index
    // symbols are fed with bars too, but they never raise alerts.
    if (this.mode === 'live' && this.watchlist.includes(symbol)) {
      const alert = this._evaluateSymbol(symbol, Date.now());
      if (alert) this._publishAlerts([alert]);
    }
  }

  // -------------------------------------------------------------- Discord alerts

  /** Keep only the newest Discord alert messages: delete the oldest when over the limit. */
  async _pruneDiscordMessages(webhookUrl, messageId) {
    if (typeof messageId === 'string' && /^\d+$/.test(messageId)) {
      this.discordMessageIds.push(messageId);
    }
    let changed = this.discordMessageIds.length > DISCORD_HISTORY_LIMIT;
    while (this.discordMessageIds.length > DISCORD_HISTORY_LIMIT) {
      const oldest = this.discordMessageIds[0];
      let result = { ok: false };
      try {
        result = await deleteDiscordMessage(webhookUrl, oldest);
      } catch {
        result = { ok: false };
      }
      if (!result.ok) {
        // Keep the id and try again after the next alert.
        break;
      }
      this.discordMessageIds.shift();
    }
    if (changed) {
      this.config.discordMessageIds = [...this.discordMessageIds];
      try {
        await this._persist();
      } catch (error) {
        console.warn(`[crosswire] Could not save Discord message list: ${error.message}`);
      }
    }
  }

  _queueDiscord(alert) {
    this.discordQueue = this.discordQueue
      .then(async () => {
        const webhook = this._effectiveWebhook();
        if (!webhook) {
          alert.discord = { status: 'disabled' };
        } else {
          const payload = buildAlertPayload(alert, this._buildMarketTrend());
          const result = await deliverToDiscord(webhook.url, payload, { attempts: 3 });
          alert.discord = result.ok
            ? { status: 'sent', deliveredAt: Date.now() }
            : { status: 'failed', error: result.error || 'Discord did not accept the alert.' };
          if (result.ok) await this._pruneDiscordMessages(webhook.url, result.messageId);
        }
        this._broadcast('alert_update', {
          alert: { id: alert.id, discord: { ...alert.discord } },
          discord: this._discordMeta(),
        });
      })
      .catch(() => {
        alert.discord = { status: 'failed', error: 'Unexpected Discord delivery error.' };
        this._broadcast('alert_update', {
          alert: { id: alert.id, discord: { ...alert.discord } },
          discord: this._discordMeta(),
        });
      });
  }

  // ---------------------------------------------------------------- state views

  _buildStocks() {
    return this.watchlist.map((symbol) => {
      const bars = this.bars.get(symbol) || [];
      const metrics = bars.length ? calcMetrics(bars) : null;
      const start = metrics ? Math.max(0, bars.length - CHART_BARS) : 0;
      const chartBars = metrics ? bars.slice(start).map(({ t, o, h, l, c, v }) => ({ t, o, h, l, c, v })) : [];
      const markers = [];

      if (metrics) {
        const indexByTime = new Map();
        chartBars.forEach((bar, index) => indexByTime.set(bar.t, index));
        const seen = new Set();
        for (const alert of this.alerts) {
          if (alert.symbol !== symbol) continue;
          const index = indexByTime.get(alert.barTime);
          if (index === undefined || seen.has(index)) continue;
          seen.add(index);
          markers.push({ index, direction: alert.direction, at: alert.at });
        }
        markers.sort((a, b) => a.index - b.index);
      }

      const lastCross = this.lastCross.get(symbol);
      return {
        symbol,
        name: symbolName(symbol),
        price: metrics?.price ?? null,
        prevClose: metrics?.prevClose ?? null,
        changePct: metrics?.changePct ?? null,
        ema: metrics?.ema ?? null,
        vwap: metrics?.vwap ?? null,
        spread: metrics?.spread ?? null,
        spreadPct: metrics?.spreadPct ?? null,
        side: metrics?.side ?? 0,
        lastCross: lastCross ? { ...lastCross } : null,
        bars: chartBars,
        emaLine: metrics ? metrics.emaSeries.slice(start) : [],
        vwapLine: metrics ? metrics.vwapSeries.slice(start) : [],
        markers,
        lastBarTime: metrics?.lastBarTime ?? null,
      };
    });
  }

  /** Daily direction of the broad market, read from SPY, QQQ and DIA versus their prior close. */
  _buildMarketTrend() {
    const indexes = MARKET_INDEXES.map(({ symbol, label }) => {
      const bars = this.bars.get(symbol);
      const metrics = bars?.length ? calcMetrics(bars) : null;
      return {
        symbol,
        label,
        price: metrics?.price ?? null,
        changePct: metrics?.changePct ?? null,
        side: metrics?.side ?? 0,
      };
    });
    const valid = indexes.filter((index) => Number.isFinite(index.changePct));
    if (!valid.length) {
      return { direction: 'flat', label: 'No data', avgChangePct: null, indexes };
    }
    const avgChangePct = valid.reduce((sum, index) => sum + index.changePct, 0) / valid.length;
    // Moves under 0.05% count as flat, so small wobbles do not flip the label.
    const signs = valid.map((index) => (Math.abs(index.changePct) < 0.05 ? 0 : Math.sign(index.changePct)));
    // Majority rule: more indexes up means Up, more down means Down.
    const up = signs.filter((sign) => sign > 0).length;
    const down = signs.filter((sign) => sign < 0).length;
    const direction = up > down ? 'up' : down > up ? 'down' : 'flat';
    const label = { up: 'Up', down: 'Down', flat: 'Flat' }[direction];
    return { direction, label, avgChangePct, indexes };
  }

  getState() {
    const creds = this._credentialState();
    const effective = this._effectiveAlpaca();
    return {
      serverNow: Date.now(),
      scanIntervalMs: this.scanIntervalMs,
      nextScanAt: this.nextScanAt,
      lastScanAt: this.lastScanAt,
      scanCount: this.scanCount,
      mode: this.mode,
      connected: this.connected,
      connectionMessage: this.connectionMessage,
      marketOpen: this.mode === 'demo' ? true : isMarketOpen(),
      notice: this.notice,
      provider: {
        mode: this.mode,
        source: creds.source,
        feed: this.mode === 'live' ? this.feed : effective?.feed || 'iex',
        hasEnvCredentials: creds.hasEnv,
        hasSavedCredentials: creds.hasSaved,
      },
      watchlist: [...this.watchlist],
      marketTrend: this._buildMarketTrend(),
      stocks: this._buildStocks(),
      alerts: this.alerts.map(cloneAlert),
      discord: this._discordMeta(),
    };
  }

  // -------------------------------------------------------------------- SSE

  addClient(res) {
    this.clients.add(res);
    this._sendEvent(res, 'state', this.getState());
  }

  removeClient(res) {
    this.clients.delete(res);
  }

  _sendEvent(res, event, data) {
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {
      this.clients.delete(res);
    }
  }

  _broadcast(event, data) {
    if (!this.clients.size) return;
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of [...this.clients]) {
      try {
        res.write(payload);
      } catch {
        this.clients.delete(res);
      }
    }
  }

  _broadcastState() {
    this._broadcast('state', this.getState());
  }

  heartbeat() {
    for (const res of [...this.clients]) {
      try {
        res.write(': ping\n\n');
      } catch {
        this.clients.delete(res);
      }
    }
  }

  // ------------------------------------------------------------- public actions

  async setWatchlist(input) {
    if (!Array.isArray(input)) throw httpError(400, 'Send the watchlist as a list of ticker symbols.');
    const symbols = [];
    for (const item of input) {
      const symbol = normalizeSymbol(item);
      if (!symbol) throw httpError(400, 'Use ticker symbols with letters, numbers, dots or dashes (for example AAPL or BRK.B).');
      if (!symbols.includes(symbol)) symbols.push(symbol);
    }
    if (symbols.length < 1) throw httpError(400, 'Keep at least one symbol on the watchlist.');
    if (symbols.length > MAX_SYMBOLS) throw httpError(400, `The watchlist can hold up to ${MAX_SYMBOLS} symbols.`);

    return this._enqueue(async () => {
      if (!this.provider) throw httpError(503, 'The data feed is not ready. Try again in a moment.');
      const added = symbols.filter((symbol) => !this.watchlist.includes(symbol));
      const removed = this.watchlist.filter((symbol) => !symbols.includes(symbol));

      const indexSet = new Set(MARKET_INDEXES.map((index) => index.symbol));
      let seeds;
      try {
        seeds = await this.provider.setSymbols(withMarketSymbols(symbols));
      } catch (error) {
        throw httpError(502, error?.message || 'Could not load market data for the new symbols.');
      }

      for (const symbol of removed) {
        this.prevSides.delete(symbol);
        this.lastCross.delete(symbol);
        this.pendingCrosses.delete(symbol);
        // Market index bars stay because the trend strip still needs them.
        if (!indexSet.has(symbol)) this.bars.delete(symbol);
      }
      for (const symbol of added) {
        this.prevSides.delete(symbol);
        this.lastCross.delete(symbol);
        const seed = seeds?.[symbol];
        if (seed?.bars?.length) this.bars.set(symbol, seed.bars);
      }

      this.watchlist = [...symbols];
      this.config.watchlist = [...symbols];
      try {
        await this._persist();
      } catch (error) {
        console.warn(`[crosswire] Could not save the watchlist: ${error.message}`);
      }

      await this.scan();
      return { ok: true, watchlist: [...this.watchlist] };
    });
  }

  async setDiscordWebhook(value) {
    if (typeof value !== 'string' || !isDiscordWebhookUrl(value)) {
      throw httpError(400, 'Paste a valid Discord webhook URL. It starts with https://discord.com/api/webhooks/.');
    }
    this.config.discordWebhook = value.trim();
    try {
      await this._persist();
    } catch (error) {
      throw httpError(500, 'Could not save the webhook on the server.');
    }
    this._broadcastState();
    return { ok: true, discord: this._discordMeta() };
  }

  async removeDiscordWebhook() {
    const envUrl = this.env.DISCORD_WEBHOOK_URL;
    if (typeof envUrl === 'string' && isDiscordWebhookUrl(envUrl)) {
      throw httpError(409, 'This webhook is set by the DISCORD_WEBHOOK_URL environment variable. Remove it there to change it.');
    }
    delete this.config.discordWebhook;
    try {
      await this._persist();
    } catch {
      throw httpError(500, 'Could not remove the webhook on the server.');
    }
    this._broadcastState();
    return { ok: true, discord: this._discordMeta() };
  }

  async testDiscord() {
    const webhook = this._effectiveWebhook();
    if (!webhook) throw httpError(400, 'Add a Discord webhook first.');
    const result = await deliverToDiscord(webhook.url, buildTestPayload(), { attempts: 2 });
    if (!result.ok) throw httpError(502, result.error || 'Discord did not accept the test alert.');
    return { ok: true };
  }

  async connectAlpaca({ keyId, secret } = {}) {
    const cleanKeyId = typeof keyId === 'string' ? keyId.trim() : '';
    const cleanSecret = typeof secret === 'string' ? secret.trim() : '';
    if (!cleanKeyId || !cleanSecret) {
      throw httpError(400, 'Enter both the Alpaca API key ID and the secret key.');
    }
    return this._runLiveSwitch(
      {
        keyId: cleanKeyId,
        secretKey: cleanSecret,
        feed: String(this.env.ALPACA_FEED || 'iex').trim().toLowerCase() || 'iex',
        source: 'ui',
      },
      { persist: true },
    );
  }

  async reconnectLive() {
    const creds = this._effectiveAlpaca();
    if (!creds) throw httpError(400, 'There are no saved Alpaca keys to reconnect with.');
    return this._runLiveSwitch(creds, { persist: false });
  }

  async disconnectAlpaca() {
    if (this._envAlpaca()) {
      throw httpError(409, 'Live keys are set by the server environment. Remove ALPACA_API_KEY and ALPACA_API_SECRET there to switch to demo data.');
    }
    delete this.config.alpacaKeyId;
    delete this.config.alpacaSecret;
    try {
      await this._persist();
    } catch {
      throw httpError(500, 'Could not clear the saved Alpaca keys on the server.');
    }
    return this._runDemoSwitch();
  }

  async shutdown() {
    if (this.scanTimer) clearInterval(this.scanTimer);
    this.scanTimer = null;
    this._clearLiveRetry();
    this.operationToken += 1;
    const provider = this.provider;
    this.provider = null;
    if (provider) {
      provider.removeAllListeners();
      try {
        await provider.stop();
      } catch {
        // Closing the server; nothing left to clean up.
      }
    }
    for (const res of this.clients) {
      try {
        res.end();
      } catch {
        // Already closed.
      }
    }
    this.clients.clear();
  }
}
