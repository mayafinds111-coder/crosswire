import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  Bell,
  Check,
  CircleAlert,
  Clock3,
  LoaderCircle,
  MessageSquare,
  Plus,
  Radio,
  Send,
  Settings,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import CandleChart from './components/CandleChart.jsx';
import SettingsDrawer from './components/SettingsDrawer.jsx';
import { api } from './lib/api.js';
import {
  etClock,
  etShort,
  money,
  relativeTime,
  signedMoney,
  signedPct,
} from './lib/format.js';

const SCAN_RING_RADIUS = 9;
const SCAN_RING_CIRCUMFERENCE = 2 * Math.PI * SCAN_RING_RADIUS;
const MAX_SYMBOLS = 20;

function LogoMark({ size = 38 }) {
  return (
    <span
      className="brand-mark"
      style={{ width: size, height: size, borderRadius: Math.round(size * 0.31) }}
      aria-hidden="true"
    >
      <svg width={Math.round(size * 0.64)} height={Math.round(size * 0.64)} viewBox="0 0 24 24" fill="none">
        <path d="M3 17.5c4.2-.6 7.3-3.7 10-8 1.7-2.6 4-4.2 7-4.4" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
        <path d="M3 6.5c4 .6 6.6 2.8 8.6 5.4" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" opacity=".5" />
        <circle cx="19.4" cy="18.2" r="2" fill="currentColor" />
      </svg>
    </span>
  );
}

function SideBadge({ side, fresh = false }) {
  if (side === 1) {
    return (
      <span className={`side-badge up ${fresh ? 'fresh' : ''}`} title="EMA 9 is above VWAP">
        <TrendingUp size={13} strokeWidth={2.4} />
        Bullish
      </span>
    );
  }
  if (side === -1) {
    return (
      <span className={`side-badge down ${fresh ? 'fresh' : ''}`} title="EMA 9 is below VWAP">
        <TrendingDown size={13} strokeWidth={2.4} />
        Bearish
      </span>
    );
  }
  return (
    <span className="side-badge flat" title="EMA 9 and VWAP are level or there is not enough data yet">
      Flat
    </span>
  );
}

function DiscordChip({ discord }) {
  const status = discord?.status || 'disabled';
  if (status === 'sent') {
    return (
      <span className="discord-chip sent" title="Delivered to Discord">
        <Check size={11} strokeWidth={2.6} />
        Sent
      </span>
    );
  }
  if (status === 'pending') {
    return (
      <span className="discord-chip pending" title="Posting to Discord">
        <LoaderCircle size={11} className="spin" />
        Sending
      </span>
    );
  }
  if (status === 'failed') {
    return (
      <span className="discord-chip failed" title={discord?.error || 'Discord delivery failed'}>
        <CircleAlert size={11} />
        Failed
      </span>
    );
  }
  return (
    <span className="discord-chip" title="No Discord webhook is connected">
      <MessageSquare size={11} />
      Not sent
    </span>
  );
}

function AlertRow({ alert, onSelect }) {
  const bullish = alert.direction === 'bullish';
  return (
    <button type="button" className={`alert-item ${alert.direction}`} onClick={() => onSelect(alert.symbol)}>
      <span className="alert-icon" aria-hidden="true">
        {bullish ? <ArrowUpRight size={17} strokeWidth={2.3} /> : <ArrowDownRight size={17} strokeWidth={2.3} />}
      </span>
      <span className="alert-body">
        <span className="alert-top">
          <b>{alert.symbol}</b>
          <span className="alert-kind">{bullish ? 'Bullish cross' : 'Bearish cross'}</span>
          <time dateTime={new Date(alert.at).toISOString()} title={`${etClock(alert.at)} · New York time`}>
            {etShort(alert.at)}
          </time>
        </span>
        <span className="alert-detail">
          EMA 9 crossed {bullish ? 'above' : 'below'} VWAP at {money(alert.price)}
        </span>
        <span className="alert-meta">
          <span className="alert-spread">{signedPct(alert.spreadPct, 3)} spread</span>
          <DiscordChip discord={alert.discord} />
        </span>
      </span>
    </button>
  );
}

function ToastCard({ alert, onClick, onClose }) {
  const bullish = alert.direction === 'bullish';
  return (
    <div
      className={`toast ${alert.direction}`}
      role="status"
      onClick={onClick}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onClick();
        }
      }}
      tabIndex={0}
    >
      <span className="toast-icon" aria-hidden="true">
        {bullish ? <ArrowUpRight size={18} strokeWidth={2.4} /> : <ArrowDownRight size={18} strokeWidth={2.4} />}
      </span>
      <div className="toast-body">
        <div className="toast-title">
          {bullish ? 'Bullish cross' : 'Bearish cross'} · {alert.symbol}
          <span className="toast-time">{etShort(alert.at)}</span>
        </div>
        <div className="toast-sub">
          EMA 9 crossed {bullish ? 'above' : 'below'} VWAP at {money(alert.price)}.
        </div>
        <div className="toast-meta">
          <DiscordChip discord={alert.discord} />
          <span>{signedPct(alert.spreadPct, 3)} spread</span>
        </div>
      </div>
      <button
        type="button"
        className="toast-close"
        aria-label="Dismiss alert"
        onClick={(event) => {
          event.stopPropagation();
          onClose();
        }}
      >
        <X size={14} />
      </button>
    </div>
  );
}

export default function App() {
  const [state, setState] = useState(null);
  const [streamStatus, setStreamStatus] = useState('connecting');
  const [selected, setSelected] = useState(null);
  const [filter, setFilter] = useState('all');
  const [bellOpen, setBellOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [toasts, setToasts] = useState([]);
  const [now, setNow] = useState(() => Date.now());
  const [tickerInput, setTickerInput] = useState('');
  const [tickerError, setTickerError] = useState('');
  const [tickerBusy, setTickerBusy] = useState(false);
  const [removeBusy, setRemoveBusy] = useState(null);
  const [dismissedNotice, setDismissedNotice] = useState(null);
  const [quickTestBusy, setQuickTestBusy] = useState(false);
  const [quickTestResult, setQuickTestResult] = useState(null);
  const [soundOn, setSoundOn] = useState(() => {
    try {
      return window.localStorage.getItem('crosswire-sound') !== 'off';
    } catch {
      return true;
    }
  });
  const [notificationPermission, setNotificationPermission] = useState(() => {
    if (typeof Notification === 'undefined') return 'unsupported';
    return Notification.permission;
  });

  const clockOffsetRef = useRef(0);
  const notifiedIdsRef = useRef(new Set());
  const toastTimersRef = useRef(new Map());
  const bellRef = useRef(null);
  const audioContextRef = useRef(null);
  const soundOnRef = useRef(soundOn);
  const notificationPermissionRef = useRef(notificationPermission);

  useEffect(() => {
    soundOnRef.current = soundOn;
    try {
      window.localStorage.setItem('crosswire-sound', soundOn ? 'on' : 'off');
    } catch {
      // Sound preference simply is not saved when storage is blocked.
    }
  }, [soundOn]);

  useEffect(() => {
    notificationPermissionRef.current = notificationPermission;
  }, [notificationPermission]);

  const ensureAudio = useCallback(() => {
    try {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return null;
      if (!audioContextRef.current) audioContextRef.current = new AudioContextClass();
      const context = audioContextRef.current;
      if (context.state === 'suspended') context.resume().catch(() => {});
      return context;
    } catch {
      return null;
    }
  }, []);

  const playAlertSound = useCallback(
    (direction) => {
      if (!soundOnRef.current) return;
      const context = ensureAudio();
      if (!context) return;
      try {
        const start = context.currentTime + 0.02;
        const notes = direction === 'bullish' ? [587.33, 880] : [493.88, 329.63];
        notes.forEach((frequency, index) => {
          const oscillator = context.createOscillator();
          const gain = context.createGain();
          const at = start + index * 0.14;
          oscillator.type = 'sine';
          oscillator.frequency.setValueAtTime(frequency, at);
          gain.gain.setValueAtTime(0.0001, at);
          gain.gain.exponentialRampToValueAtTime(0.085, at + 0.025);
          gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.34);
          oscillator.connect(gain);
          gain.connect(context.destination);
          oscillator.start(at);
          oscillator.stop(at + 0.36);
        });
      } catch {
        // Audio is a nice-to-have; alerts still show on screen and in Discord.
      }
    },
    [ensureAudio],
  );

  useEffect(() => {
    const unlock = () => {
      if (soundOnRef.current) ensureAudio();
    };
    window.addEventListener('pointerdown', unlock, { once: true });
    return () => window.removeEventListener('pointerdown', unlock);
  }, [ensureAudio]);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    const source = new EventSource('/api/stream');

    const notify = (alert) => {
      if (notifiedIdsRef.current.has(alert.id)) return;
      notifiedIdsRef.current.add(alert.id);

      setUnread((count) => count + 1);
      setToasts((current) => [alert.id, ...current.filter((id) => id !== alert.id)].slice(0, 4));

      const existingTimer = toastTimersRef.current.get(alert.id);
      if (existingTimer) clearTimeout(existingTimer);
      const timer = setTimeout(() => {
        setToasts((current) => current.filter((id) => id !== alert.id));
        toastTimersRef.current.delete(alert.id);
      }, 9000);
      toastTimersRef.current.set(alert.id, timer);

      playAlertSound(alert.direction);

      if (notificationPermissionRef.current === 'granted' && typeof Notification !== 'undefined') {
        const bullish = alert.direction === 'bullish';
        try {
          const notification = new Notification(`${bullish ? 'Bullish' : 'Bearish'} cross · ${alert.symbol}`, {
            body: `EMA 9 crossed ${bullish ? 'above' : 'below'} VWAP at ${money(alert.price)}. Spread ${signedPct(alert.spreadPct, 3)}.`,
            tag: alert.id,
            silent: true,
          });
          notification.onclick = () => {
            window.focus();
            setSelected(alert.symbol);
            notification.close();
          };
        } catch {
          // Some browsers block page-level notifications even after permission is granted.
        }
      }
    };

    source.onopen = () => setStreamStatus('open');
    source.onerror = () => setStreamStatus('reconnecting');
    source.addEventListener('state', (event) => {
      try {
        const next = JSON.parse(event.data);
        clockOffsetRef.current = next.serverNow - Date.now();
        setState(next);
        setStreamStatus('open');
      } catch {
        // Ignore a malformed event and use the next state update.
      }
    });
    source.addEventListener('alerts', (event) => {
      try {
        const payload = JSON.parse(event.data);
        for (const alert of payload.alerts || []) notify(alert);
      } catch {
        // Ignore a malformed alert event.
      }
    });
    source.addEventListener('alert_update', (event) => {
      try {
        const payload = JSON.parse(event.data);
        setState((current) => {
          if (!current) return current;
          return {
            ...current,
            alerts: current.alerts.map((alert) =>
              alert.id === payload.alert.id ? { ...alert, discord: payload.alert.discord } : alert,
            ),
            discord: payload.discord || current.discord,
          };
        });
      } catch {
        // Ignore a malformed delivery update.
      }
    });

    return () => {
      source.close();
      for (const timer of toastTimersRef.current.values()) clearTimeout(timer);
      toastTimersRef.current.clear();
    };
  }, [playAlertSound]);

  useEffect(() => {
    if (!bellOpen) return undefined;
    const onPointerDown = (event) => {
      if (bellRef.current && !bellRef.current.contains(event.target)) setBellOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [bellOpen]);

  useEffect(() => {
    const notice = state?.notice || null;
    if (!notice) setDismissedNotice(null);
  }, [state?.notice]);

  useEffect(() => {
    setQuickTestResult(null);
  }, [state?.discord?.configured, state?.discord?.masked]);

  const watchlistKey = state?.watchlist?.join(',') || '';
  useEffect(() => {
    if (!state?.watchlist?.length) return;
    setSelected((current) => (current && state.watchlist.includes(current) ? current : state.watchlist[0]));
  }, [watchlistKey]); // Run when the watchlist membership changes.

  const stocks = state?.stocks || [];
  const marketTrend = state?.marketTrend || null;
  const alerts = state?.alerts || [];
  const watchlist = state?.watchlist || [];
  const selectedStock = stocks.find((stock) => stock.symbol === selected) || stocks[0] || null;
  const isLive = state?.mode === 'live';
  const provider = state?.provider || {};
  const discord = state?.discord || { configured: false, counts: { sent: 0, failed: 0, pending: 0, disabled: 0 } };
  const discordCounts = discord.counts || { sent: 0, failed: 0, pending: 0, disabled: 0 };

  const syncedNow = now + clockOffsetRef.current;
  const remainingMs = state?.nextScanAt ? Math.max(0, state.nextScanAt - syncedNow) : 0;
  const secondsLeft = remainingMs / 1000;
  const scanProgress = state ? Math.min(1, Math.max(0, 1 - remainingMs / state.scanIntervalMs)) : 0;
  const ringOffset = SCAN_RING_CIRCUMFERENCE * (1 - scanProgress);

  const bullishCount = stocks.filter((stock) => stock.side === 1).length;
  const bearishCount = stocks.filter((stock) => stock.side === -1).length;
  const totalCount = stocks.length;
  const bullishPct = totalCount ? (bullishCount / totalCount) * 100 : 0;
  const bearishPct = totalCount ? (bearishCount / totalCount) * 100 : 0;

  const filteredStocks = useMemo(() => {
    if (filter === 'bullish') return stocks.filter((stock) => stock.side === 1);
    if (filter === 'bearish') return stocks.filter((stock) => stock.side === -1);
    return stocks;
  }, [filter, stocks]);

  const openSettings = useCallback(() => {
    setSettingsOpen(true);
    setBellOpen(false);
  }, []);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);

  const dismissToast = useCallback((id) => {
    setToasts((current) => current.filter((toastId) => toastId !== id));
    const timer = toastTimersRef.current.get(id);
    if (timer) {
      clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
  }, []);

  const selectSymbol = useCallback(
    (symbol) => {
      setSelected(symbol);
      setBellOpen(false);
      setSettingsOpen(false);
    },
    [],
  );

  const toggleBell = () => {
    setBellOpen((open) => !open);
    setUnread(0);
  };

  const requestNotifications = useCallback(async () => {
    if (typeof Notification === 'undefined') return;
    try {
      const permission = await Notification.requestPermission();
      setNotificationPermission(permission);
    } catch {
      // Keep the previous permission state when the browser refuses the request.
    }
  }, []);

  const handleAddTicker = async (event) => {
    event.preventDefault();
    const symbol = tickerInput.trim().toUpperCase();
    if (!symbol) return;
    if (watchlist.length >= MAX_SYMBOLS) {
      setTickerError(`The watchlist can hold up to ${MAX_SYMBOLS} symbols. Remove one first.`);
      return;
    }
    if (watchlist.includes(symbol)) {
      setTickerError(`${symbol} is already on your watchlist.`);
      return;
    }
    setTickerBusy(true);
    setTickerError('');
    try {
      await api('/api/watchlist', { method: 'POST', body: { symbols: [...watchlist, symbol] } });
      setTickerInput('');
      setFilter('all');
      setSelected(symbol);
    } catch (error) {
      setTickerError(error.message);
    } finally {
      setTickerBusy(false);
    }
  };

  const handleRemoveTicker = async (symbol) => {
    if (watchlist.length <= 1) {
      setTickerError('Keep at least one symbol on the watchlist.');
      return;
    }
    setRemoveBusy(symbol);
    setTickerError('');
    try {
      const next = watchlist.filter((item) => item !== symbol);
      await api('/api/watchlist', { method: 'POST', body: { symbols: next } });
      if (selected === symbol) setSelected(next[0]);
    } catch (error) {
      setTickerError(error.message);
    } finally {
      setRemoveBusy(null);
    }
  };

  const handleQuickTest = async () => {
    setQuickTestBusy(true);
    setQuickTestResult(null);
    try {
      await api('/api/settings/discord/test', { method: 'POST' });
      setQuickTestResult({ ok: true, message: 'Test alert sent. Check your Discord channel.' });
    } catch (error) {
      setQuickTestResult({ ok: false, message: error.message });
    } finally {
      setQuickTestBusy(false);
    }
  };

  if (!state) {
    return (
      <div className="boot-screen">
        <LogoMark size={48} />
        <div className="boot-name">Crosswire</div>
        <div className="boot-status">
          <LoaderCircle size={15} className="spin" />
          {streamStatus === 'open' ? 'Loading the screen…' : 'Connecting to the screener…'}
        </div>
        <p>Loading 3-minute charts and checking the data feed.</p>
      </div>
    );
  }

  const notice = state.notice && state.notice !== dismissedNotice ? state.notice : null;
  const lastCrossFresh = (lastCross) => Boolean(lastCross && syncedNow - lastCross.at < 15000);
  const recentAlerts = alerts.slice(0, 7);

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-inner">
          <a
            className="brand"
            href="/"
            aria-label="Crosswire home"
            onClick={(event) => {
              event.preventDefault();
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          >
            <LogoMark />
            <span className="brand-text">
              <span className="brand-name">Crosswire</span>
              <span className="brand-sub">EMA 9 × VWAP screener</span>
            </span>
          </a>

          <div className="top-status" aria-label="Feed status">
            <span className={`status-pill ${isLive ? 'live' : 'demo'}`} title={state.connectionMessage}>
              <span className="dot" />
              {isLive ? `Live · Alpaca ${String(provider.feed || 'iex').toUpperCase()}` : 'Demo data'}
            </span>
            <span className="status-pill hide-md">
              {isLive ? (
                <>
                  <Clock3 size={12} />
                  {state.marketOpen ? 'Market open' : 'Market closed'}
                </>
              ) : (
                <>
                  <Radio size={12} />
                  Simulated · always on
                </>
              )}
            </span>
            {isLive && !state.connected && (
              <span className="status-pill warn" title={state.connectionMessage}>
                <span className="dot" />
                {state.connectionMessage || 'Reconnecting live feed…'}
              </span>
            )}
            {streamStatus !== 'open' && (
              <span className="status-pill warn">
                <span className="dot" />
                Reconnecting dashboard…
              </span>
            )}
            <div className="scan-timer" title="The screen checks every symbol every 5 seconds">
              <svg className="scan-ring" width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
                <circle className="track" cx="12" cy="12" r={SCAN_RING_RADIUS} />
                <circle
                  className="progress"
                  cx="12"
                  cy="12"
                  r={SCAN_RING_RADIUS}
                  strokeDasharray={SCAN_RING_CIRCUMFERENCE}
                  strokeDashoffset={ringOffset}
                />
              </svg>
              <span>
                Next scan <b>{secondsLeft.toFixed(1)}s</b>
              </span>
            </div>
          </div>

          <div className="top-actions">
            <button
              type="button"
              className={`discord-pill ${discord.configured ? 'on' : ''}`}
              onClick={openSettings}
              title={discord.configured ? 'Discord webhook is connected' : 'Connect a Discord webhook'}
            >
              <MessageSquare size={15} />
              <span>{discord.configured ? 'Discord on' : 'Connect Discord'}</span>
            </button>

            <div className="bell-wrap" ref={bellRef}>
              <button
                type="button"
                className="icon-btn"
                aria-label={`Recent alerts${unread ? `, ${unread} unread` : ''}`}
                aria-expanded={bellOpen}
                onClick={toggleBell}
              >
                <Bell size={18} />
                {unread > 0 && <span className="unread">{unread > 9 ? '9+' : unread}</span>}
              </button>
              {bellOpen && (
                <div className="bell-pop" role="dialog" aria-label="Recent alerts">
                  <div className="bell-head">
                    <div>
                      <b>Recent alerts</b>
                      <span>{alerts.length ? `${alerts.length} cross${alerts.length === 1 ? '' : 'es'} logged` : 'No crosses yet'}</span>
                    </div>
                    <button type="button" className="icon-btn tiny" aria-label="Close recent alerts" onClick={() => setBellOpen(false)}>
                      <X size={15} />
                    </button>
                  </div>
                  {recentAlerts.length ? (
                    <div className="bell-list">
                      {recentAlerts.map((alert) => (
                        <AlertRow key={alert.id} alert={alert} onSelect={selectSymbol} />
                      ))}
                    </div>
                  ) : (
                    <div className="bell-empty">
                      The screen runs every 5 seconds. New EMA 9 × VWAP crosses will appear here.
                    </div>
                  )}
                  <div className="bell-foot">Alerts stay in the live feed on the right.</div>
                </div>
              )}
            </div>

            <button type="button" className="icon-btn" aria-label="Open settings" onClick={openSettings}>
              <Settings size={18} />
            </button>
          </div>
        </div>
      </header>

      <main className="page">
        <section className="intro">
          <div>
            <div className="eyebrow">3-minute momentum screener</div>
            <h1>
              Catch the cross. <em>Act on the move.</em>
            </h1>
            <p>
              EMA 9 crossing VWAP across your US watchlist, re-screened every 5 seconds. The moment momentum flips,
              Crosswire posts the signal to Discord and lights up this screen.
            </p>
          </div>
          <div className="intro-formula" aria-label="Signal rules">
            <div className="formula-row">
              <span className="formula-icon up"><TrendingUp size={15} /></span>
              <div>
                <b>Bullish cross</b>
                <span>EMA 9 moves above VWAP</span>
              </div>
            </div>
            <div className="formula-row">
              <span className="formula-icon down"><TrendingDown size={15} /></span>
              <div>
                <b>Bearish cross</b>
                <span>EMA 9 moves below VWAP</span>
              </div>
            </div>
          </div>
        </section>

        {marketTrend && (
          <section className={`market-strip ${marketTrend.direction}`} aria-label="Market trend today">
            <div className="market-strip-main">
              <span className="market-strip-tag">Market today</span>
              <b className="market-strip-dir">
                {marketTrend.direction === 'up' && <TrendingUp size={15} strokeWidth={2.4} />}
                {marketTrend.direction === 'down' && <TrendingDown size={15} strokeWidth={2.4} />}
                {marketTrend.label}
              </b>
            </div>
            <div className="market-strip-indexes">
              {(marketTrend.indexes || []).map((index) => (
                <span key={index.symbol} className="market-strip-index">
                  {index.label} <em>{index.symbol}</em>
                  {Number.isFinite(index.changePct) ? (
                    <b className={index.changePct >= 0 ? 'up' : 'down'}>{signedPct(index.changePct)}</b>
                  ) : (
                    <b className="flat">—</b>
                  )}
                </span>
              ))}
            </div>
          </section>
        )}

        {notice && (
          <div className="notice-banner" role="alert">
            <CircleAlert size={16} />
            <span>{notice}</span>
            <button type="button" aria-label="Dismiss notice" onClick={() => setDismissedNotice(state.notice)}>
              <X size={15} />
            </button>
          </div>
        )}

        {!isLive && (
          <div className="demo-strip">
            <span>
              <b>Demo mode.</b> Prices are simulated so you can see the screen and alerts in action. Connect Alpaca
              for live IEX quotes.
            </span>
            <button type="button" onClick={openSettings}>
              {provider.hasEnvCredentials || provider.hasSavedCredentials ? 'Open live feed settings' : 'Connect live feed'}
              <ArrowUpRight size={14} />
            </button>
          </div>
        )}

        <section className="stats-grid" aria-label="Momentum summary">
          <div className="stat-card up">
            <div className="stat-head">
              <span className="stat-ico"><TrendingUp size={15} /></span>
              Above VWAP
              <span className="stat-badge">Bullish</span>
            </div>
            <div className="stat-value">
              {bullishCount}
              <small>/ {totalCount} stocks</small>
            </div>
            <div className="stat-foot">EMA 9 is above VWAP right now</div>
            <div className="stat-meter"><span style={{ width: `${bullishPct}%` }} /></div>
          </div>

          <div className="stat-card down">
            <div className="stat-head">
              <span className="stat-ico"><TrendingDown size={15} /></span>
              Below VWAP
              <span className="stat-badge">Bearish</span>
            </div>
            <div className="stat-value">
              {bearishCount}
              <small>/ {totalCount} stocks</small>
            </div>
            <div className="stat-foot">EMA 9 is below VWAP right now</div>
            <div className="stat-meter"><span style={{ width: `${bearishPct}%` }} /></div>
          </div>

          <div className="stat-card amber">
            <div className="stat-head">
              <span className="stat-ico"><Activity size={15} /></span>
              Crosses logged
              <span className="stat-badge">Live feed</span>
            </div>
            <div className="stat-value">{alerts.length}</div>
            <div className="stat-foot">
              {alerts[0] ? `Latest: ${alerts[0].symbol} · ${etClock(alerts[0].at)}` : 'Waiting for the first cross'}
            </div>
            <div className="stat-foot subtle">Every 5 seconds, 3-minute bars</div>
          </div>

          <div className="stat-card violet">
            <div className="stat-head">
              <span className="stat-ico"><MessageSquare size={15} /></span>
              Discord delivery
              <span className="stat-badge">{discord.configured ? 'Connected' : 'Not connected'}</span>
            </div>
            <div className="stat-value">
              {discordCounts.sent}
              <small>/ {alerts.length} alerts</small>
            </div>
            <div className="stat-foot">
              {!discord.configured ? (
                <button type="button" className="stat-link" onClick={openSettings}>
                  Connect a webhook to send alerts →
                </button>
              ) : discordCounts.failed > 0 ? (
                `${discordCounts.failed} failed to deliver — check the webhook`
              ) : discordCounts.pending > 0 ? (
                `${discordCounts.pending} sending to Discord…`
              ) : alerts.length > 0 ? (
                'Every cross delivered to Discord'
              ) : (
                'Ready for the first cross'
              )}
            </div>
          </div>
        </section>

        <div className="dashboard-grid">
          <div className="main-col">
            <section className="panel chart-panel" aria-label="Selected stock chart">
              {selectedStock ? (
                <>
                  <div className="chart-head">
                    <div className="chart-id">
                      <div className="chart-title-row">
                        <h2>{selectedStock.symbol}</h2>
                        <span className="company">{selectedStock.name}</span>
                        <SideBadge side={selectedStock.side} fresh={lastCrossFresh(selectedStock.lastCross)} />
                      </div>
                      <div className="chart-price-row">
                        <span className="big-price">{money(selectedStock.price)}</span>
                        {Number.isFinite(selectedStock.changePct) ? (
                          <span className={`chg ${selectedStock.changePct >= 0 ? 'up' : 'down'}`}>
                            {selectedStock.changePct >= 0 ? <ArrowUpRight size={13} /> : <ArrowDownRight size={13} />}
                            {signedPct(selectedStock.changePct)}
                          </span>
                        ) : (
                          <span className="chg flat">—</span>
                        )}
                        <span className="chart-updated">
                          {selectedStock.lastBarTime ? `Last bar ${etClock(selectedStock.lastBarTime, false)}` : 'Waiting for bars'}
                        </span>
                      </div>
                    </div>
                    <div className="chart-legend">
                      <span className="legend-item"><i className="legend-dot ema" />EMA 9</span>
                      <span className="legend-item"><i className="legend-dot vwap" />VWAP</span>
                      <span className="tf-chip">3-minute</span>
                    </div>
                  </div>

                  <CandleChart stock={selectedStock} />

                  <div className="chart-foot">
                    <div className="mini-metric">
                      <span>EMA 9</span>
                      <b>{money(selectedStock.ema)}</b>
                    </div>
                    <div className="mini-metric">
                      <span>Session VWAP</span>
                      <b>{money(selectedStock.vwap)}</b>
                    </div>
                    <div className="mini-metric">
                      <span>Spread</span>
                      <b className={selectedStock.side === 1 ? 'up' : selectedStock.side === -1 ? 'down' : ''}>
                        {signedMoney(selectedStock.spread)}{' '}
                        <small>{Number.isFinite(selectedStock.spreadPct) ? `(${signedPct(selectedStock.spreadPct, 3)})` : ''}</small>
                      </b>
                    </div>
                    <div className="mini-metric">
                      <span>Last signal</span>
                      <b className={selectedStock.lastCross ? (selectedStock.lastCross.direction === 'bullish' ? 'up' : 'down') : ''}>
                        {selectedStock.lastCross
                          ? `${selectedStock.lastCross.direction === 'bullish' ? 'Bullish' : 'Bearish'} · ${relativeTime(selectedStock.lastCross.at, syncedNow)}`
                          : 'None yet'}
                      </b>
                    </div>
                  </div>
                </>
              ) : (
                <div className="chart-panel-empty">Add a ticker to see its 3-minute chart.</div>
              )}
            </section>

            <section className="panel table-panel" aria-label="Watchlist screener">
              <div className="table-head">
                <div className="table-title">
                  <h2>Watchlist</h2>
                  <p>{totalCount} symbols · EMA 9 and VWAP refreshed every {Math.round((state.scanIntervalMs || 5000) / 100) / 10} seconds</p>
                </div>
                <div className="table-controls">
                  <div className="segmented" role="group" aria-label="Filter by momentum">
                    <button type="button" className={filter === 'all' ? 'active' : ''} onClick={() => setFilter('all')}>
                      All <span className="seg-count">{totalCount}</span>
                    </button>
                    <button type="button" className={`${filter === 'bullish' ? 'active up' : ''}`} onClick={() => setFilter('bullish')}>
                      Bullish <span className="seg-count">{bullishCount}</span>
                    </button>
                    <button type="button" className={`${filter === 'bearish' ? 'active down' : ''}`} onClick={() => setFilter('bearish')}>
                      Bearish <span className="seg-count">{bearishCount}</span>
                    </button>
                  </div>
                  <form className="add-form" onSubmit={handleAddTicker}>
                    <input
                      aria-label="Add ticker symbol"
                      placeholder="Add ticker"
                      value={tickerInput}
                      onChange={(event) => {
                        setTickerInput(event.target.value.toUpperCase());
                        if (tickerError) setTickerError('');
                      }}
                      maxLength={10}
                      spellCheck="false"
                      autoComplete="off"
                      autoCapitalize="characters"
                    />
                    <button type="submit" aria-label="Add ticker to watchlist" disabled={tickerBusy || !tickerInput.trim()}>
                      {tickerBusy ? <LoaderCircle size={16} className="spin" /> : <Plus size={17} />}
                    </button>
                  </form>
                </div>
              </div>

              {tickerError && <div className="inline-error" role="alert">{tickerError}</div>}

              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Symbol</th>
                      <th>Price</th>
                      <th>EMA 9</th>
                      <th>VWAP</th>
                      <th>Spread</th>
                      <th>Momentum</th>
                      <th>Last cross</th>
                      <th aria-label="Remove from watchlist" />
                    </tr>
                  </thead>
                  <tbody>
                    {filteredStocks.map((stock) => {
                      const isSelected = selectedStock?.symbol === stock.symbol;
                      const fresh = lastCrossFresh(stock.lastCross);
                      const up = stock.changePct >= 0;
                      return (
                        <tr
                          key={stock.symbol}
                          className={isSelected ? 'selected' : ''}
                          onClick={() => setSelected(stock.symbol)}
                          onKeyDown={(event) => {
                            if (event.target !== event.currentTarget) return;
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault();
                              setSelected(stock.symbol);
                            }
                          }}
                          tabIndex={0}
                          aria-label={`Show ${stock.symbol} chart`}
                          aria-selected={isSelected}
                        >
                          <td>
                            <div className="sym-cell">
                              <span className="sym">{stock.symbol}</span>
                              <span className="co">{stock.name}</span>
                            </div>
                          </td>
                          <td>
                            <div className="num-cell">
                              <b>{money(stock.price)}</b>
                              {Number.isFinite(stock.changePct) ? (
                                <span className={`chg ${up ? 'up' : 'down'}`}>
                                  {up ? <ArrowUpRight size={12} /> : <ArrowDownRight size={12} />}
                                  {signedPct(stock.changePct)}
                                </span>
                              ) : (
                                <span className="chg flat">—</span>
                              )}
                            </div>
                          </td>
                          <td className="mono">{money(stock.ema)}</td>
                          <td className="mono">{money(stock.vwap)}</td>
                          <td>
                            <div className={`spread-cell ${stock.side === 1 ? 'up' : stock.side === -1 ? 'down' : 'flat'}`}>
                              <b>{signedPct(stock.spreadPct, 2)}</b>
                              <span>{signedMoney(stock.spread)}</span>
                            </div>
                          </td>
                          <td>
                            <SideBadge side={stock.side} fresh={fresh} />
                          </td>
                          <td>
                            {stock.lastCross ? (
                              <div className={`cross-cell ${stock.lastCross.direction}`}>
                                <span className="cross-time">{relativeTime(stock.lastCross.at, syncedNow)}</span>
                                <span className="cross-dir">{stock.lastCross.direction === 'bullish' ? 'Bullish' : 'Bearish'}</span>
                              </div>
                            ) : (
                              <span className="muted-dash">—</span>
                            )}
                          </td>
                          <td>
                            <button
                              type="button"
                              className="row-remove"
                              aria-label={`Remove ${stock.symbol} from watchlist`}
                              title={watchlist.length <= 1 ? 'Keep at least one symbol' : `Remove ${stock.symbol}`}
                              disabled={removeBusy === stock.symbol || watchlist.length <= 1}
                              onClick={(event) => {
                                event.stopPropagation();
                                handleRemoveTicker(stock.symbol);
                              }}
                            >
                              {removeBusy === stock.symbol ? <LoaderCircle size={14} className="spin" /> : <X size={15} />}
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>

                {filteredStocks.length === 0 && (
                  <div className="table-empty">
                    {filter === 'bullish' ? (
                      <>
                        <b>No stocks are above VWAP right now.</b>
                        <span>Switch to All to see the full watchlist.</span>
                      </>
                    ) : (
                      <>
                        <b>No stocks are below VWAP right now.</b>
                        <span>Switch to All to see the full watchlist.</span>
                      </>
                    )}
                    <button type="button" className="btn secondary small" onClick={() => setFilter('all')}>
                      Show all stocks
                    </button>
                  </div>
                )}
              </div>
            </section>

            <p className="disclaimer">
              Crosswire is an information tool, not financial advice. Signals use EMA 9 and session VWAP on 3-minute
              bars. {isLive ? `Live data uses Alpaca's ${String(provider.feed || 'iex').toUpperCase()} feed: real-time, but not consolidated across every US exchange.` : 'Demo prices are simulated and must not be used for trading decisions.'}
            </p>
          </div>

          <aside className="side-col">
            <section className="panel feed-panel" aria-label="Alert feed">
              <div className="panel-head">
                <div>
                  <h2>Alert feed</h2>
                  <p>Every EMA 9 × VWAP cross, newest first</p>
                </div>
                <span className="feed-count">{alerts.length}</span>
              </div>
              <div className="feed-list" aria-live="polite">
                {alerts.length === 0 ? (
                  <div className="feed-empty">
                    <div className="feed-orb" aria-hidden="true">
                      <Activity size={22} />
                    </div>
                    <b>Watching for the first cross.</b>
                    <span>
                      The screen runs every 5 seconds and checks EMA 9 against VWAP on each 3-minute chart.
                    </span>
                  </div>
                ) : (
                  alerts.map((alert) => (
                    <AlertRow key={alert.id} alert={alert} onSelect={selectSymbol} />
                  ))
                )}
              </div>
            </section>

            <section className="panel discord-panel" aria-label="Discord delivery">
              <div className="discord-head">
                <div className="discord-logo"><MessageSquare size={16} /></div>
                <div>
                  <h3>Discord alerts</h3>
                  <p>{discord.configured ? 'Webhook connected' : 'Webhook not connected'}</p>
                </div>
                <span className={`status-dot ${discord.configured ? 'on' : 'off'}`} />
              </div>

              {discord.configured ? (
                <>
                  <div className="delivery-stats">
                    <div>
                      <b>{discordCounts.sent}</b>
                      <span>delivered</span>
                    </div>
                    <div>
                      <b>{discordCounts.pending}</b>
                      <span>sending</span>
                    </div>
                    <div>
                      <b>{discordCounts.failed}</b>
                      <span>failed</span>
                    </div>
                  </div>
                  <p className="masked-url" title="Only the webhook ID is shown; the token stays on the server.">{discord.masked}</p>
                  <div className="discord-actions">
                    <button type="button" className="btn secondary small" onClick={handleQuickTest} disabled={quickTestBusy}>
                      {quickTestBusy ? <LoaderCircle size={14} className="spin" /> : <Send size={14} />}
                      {quickTestBusy ? 'Sending…' : 'Send test alert'}
                    </button>
                    <button type="button" className="btn ghost small" onClick={openSettings}>
                      Manage
                    </button>
                  </div>
                  {quickTestResult && (
                    <p className={`test-result ${quickTestResult.ok ? 'ok' : 'error'}`} role="status">
                      {quickTestResult.message}
                    </p>
                  )}
                </>
              ) : (
                <>
                  <p className="discord-copy">
                    Each cross posts as a short line such as <b>AAPL — crossed above — Buy at $278.42</b>{' '}
                    (EMA 9 crossed up over VWAP) or <b>AAPL — crossed below — Sell at $278.42</b> (EMA 9 crossed down
                    under VWAP), even when this tab is closed. You only need a channel webhook URL.
                  </p>
                  <button type="button" className="btn primary small wide" onClick={openSettings}>
                    <MessageSquare size={15} />
                    Connect Discord webhook
                  </button>
                </>
              )}
            </section>
          </aside>
        </div>
      </main>

      <div className="toast-stack" aria-live="polite">
        {toasts.map((id) => {
          const alert = alerts.find((item) => item.id === id);
          if (!alert) return null;
          return (
            <ToastCard
              key={id}
              alert={alert}
              onClick={() => {
                selectSymbol(alert.symbol);
                dismissToast(id);
              }}
              onClose={() => dismissToast(id)}
            />
          );
        })}
      </div>

      {settingsOpen && (
        <SettingsDrawer
          state={state}
          soundOn={soundOn}
          onSoundChange={setSoundOn}
          notificationPermission={notificationPermission}
          onRequestNotifications={requestNotifications}
          onClose={closeSettings}
        />
      )}
    </div>
  );
}
