import { useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  CircleAlert,
  ExternalLink,
  Eye,
  EyeOff,
  LoaderCircle,
  MessageSquare,
  RefreshCw,
  Send,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import { api } from '../lib/api.js';

export default function SettingsDrawer({
  state,
  soundOn,
  onSoundChange,
  notificationPermission,
  onRequestNotifications,
  onClose,
}) {
  const [webhookInput, setWebhookInput] = useState('');
  const [showWebhook, setShowWebhook] = useState(false);
  const [discordBusy, setDiscordBusy] = useState(null);
  const [discordMessage, setDiscordMessage] = useState(null);

  const [keyId, setKeyId] = useState('');
  const [secret, setSecret] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const [alpacaBusy, setAlpacaBusy] = useState(null);
  const [alpacaMessage, setAlpacaMessage] = useState(null);

  const closeButtonRef = useRef(null);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (event) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    closeButtonRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  const discord = state.discord || { configured: false, source: null, masked: null };
  const provider = state.provider || {};
  const isLive = provider.mode === 'live';
  const fromEnv = Boolean(provider.hasEnvCredentials);
  const hasSaved = Boolean(provider.hasSavedCredentials);
  const hasCreds = fromEnv || hasSaved;

  const saveWebhook = async (event) => {
    event.preventDefault();
    const value = webhookInput.trim();
    if (!value) {
      setDiscordMessage({ kind: 'error', text: 'Paste your Discord webhook URL first.' });
      return;
    }
    setDiscordBusy('save');
    setDiscordMessage(null);
    try {
      await api('/api/settings/discord', { method: 'POST', body: { webhookUrl: value } });
      setWebhookInput('');
      setDiscordMessage({
        kind: 'ok',
        text: discord.configured
          ? 'Webhook replaced. New crosses will post to the new channel.'
          : 'Webhook saved. New crosses will post to Discord within seconds.',
      });
    } catch (error) {
      setDiscordMessage({ kind: 'error', text: error.message });
    } finally {
      setDiscordBusy(null);
    }
  };

  const testWebhook = async () => {
    setDiscordBusy('test');
    setDiscordMessage(null);
    try {
      await api('/api/settings/discord/test', { method: 'POST' });
      setDiscordMessage({ kind: 'ok', text: 'Test alert sent. Check your Discord channel.' });
    } catch (error) {
      setDiscordMessage({ kind: 'error', text: error.message });
    } finally {
      setDiscordBusy(null);
    }
  };

  const removeWebhook = async () => {
    setDiscordBusy('remove');
    setDiscordMessage(null);
    try {
      await api('/api/settings/discord', { method: 'DELETE' });
      setWebhookInput('');
      setDiscordMessage({ kind: 'ok', text: 'Webhook removed. Discord alerts are now off.' });
    } catch (error) {
      setDiscordMessage({ kind: 'error', text: error.message });
    } finally {
      setDiscordBusy(null);
    }
  };

  const connectAlpaca = async (event) => {
    event.preventDefault();
    if (!keyId.trim() || !secret.trim()) {
      setAlpacaMessage({ kind: 'error', text: 'Enter both the Alpaca API key ID and the secret key.' });
      return;
    }
    setAlpacaBusy('connect');
    setAlpacaMessage(null);
    try {
      await api('/api/settings/alpaca', {
        method: 'POST',
        body: { keyId: keyId.trim(), secret: secret.trim() },
      });
      setSecret('');
      setAlpacaMessage({
        kind: 'ok',
        text: 'Keys accepted. Crosswire is loading 3-minute bars from Alpaca IEX.',
      });
    } catch (error) {
      setAlpacaMessage({ kind: 'error', text: error.message });
    } finally {
      setAlpacaBusy(null);
    }
  };

  const reconnectAlpaca = async () => {
    setAlpacaBusy('reconnect');
    setAlpacaMessage(null);
    try {
      await api('/api/settings/alpaca/reconnect', { method: 'POST' });
      setAlpacaMessage({ kind: 'ok', text: 'Reconnecting to Alpaca IEX…' });
    } catch (error) {
      setAlpacaMessage({ kind: 'error', text: error.message });
    } finally {
      setAlpacaBusy(null);
    }
  };

  const disconnectAlpaca = async () => {
    setAlpacaBusy('disconnect');
    setAlpacaMessage(null);
    try {
      await api('/api/settings/alpaca', { method: 'DELETE' });
      setAlpacaMessage({ kind: 'ok', text: 'Saved keys cleared. Crosswire is using simulated data.' });
    } catch (error) {
      setAlpacaMessage({ kind: 'error', text: error.message });
    } finally {
      setAlpacaBusy(null);
    }
  };

  const notificationCopy =
    notificationPermission === 'granted'
      ? 'On. A browser notification appears for each new cross while this page is open.'
      : notificationPermission === 'denied'
        ? 'Blocked. Allow notifications for this site in your browser settings to turn them on.'
        : notificationPermission === 'unsupported'
          ? 'This browser does not support desktop notifications.'
          : 'Get a browser notification for each new cross while this page is open.';

  return (
    <div
      className="drawer-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className="drawer" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <div className="drawer-head">
          <div>
            <div className="drawer-kicker">Connections</div>
            <h2 id="settings-title">Settings</h2>
            <p>Connect Discord, choose your data feed, and set how this browser tells you about new crosses.</p>
          </div>
          <button ref={closeButtonRef} type="button" className="icon-btn" aria-label="Close settings" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="drawer-body">
          <section className="settings-section" aria-labelledby="discord-settings-title">
            <div className="settings-section-head">
              <span className="settings-icon discord"><MessageSquare size={16} /></span>
              <h3 id="discord-settings-title">Discord alerts</h3>
            </div>
            <p className="settings-desc">
              Crosswire posts one short line to your Discord channel the moment EMA 9 crosses VWAP. Delivery runs on
              the server, so you do not need this page open.
            </p>

            <div className="discord-format" aria-label="Discord alert format">
              <span className="format-tag buy">Bullish cross</span>
              <code>AAPL — EMA 9 crossed above VWAP — Buy at $278.42</code>
              <span className="format-tag sell">Bearish cross</span>
              <code>AAPL — EMA 9 crossed below VWAP — Sell at $278.42</code>
            </div>

            {discord.configured && (
              <div className={`settings-status ${discord.source === 'env' ? 'on' : 'on'}`}>
                <span className="status-dot" />
                <div>
                  <b>{discord.source === 'env' ? 'Webhook set by the server environment' : 'Webhook saved on this server'}</b>
                  {discord.source === 'env'
                    ? 'Managed with DISCORD_WEBHOOK_URL. Change it there to use a different channel.'
                    : 'New crosses post here automatically.'}
                  <span className="masked-inline">{discord.masked}</span>
                </div>
              </div>
            )}

            {discord.source === 'env' ? (
              <div className="settings-actions">
                <button type="button" className="btn secondary small" onClick={testWebhook} disabled={discordBusy !== null}>
                  {discordBusy === 'test' ? <LoaderCircle size={14} className="spin" /> : <Send size={14} />}
                  {discordBusy === 'test' ? 'Sending…' : 'Send test alert'}
                </button>
              </div>
            ) : (
              <form onSubmit={saveWebhook} noValidate>
                <div className="field">
                  <label htmlFor="discord-webhook">Webhook URL</label>
                  <div className="input-wrap">
                    <input
                      id="discord-webhook"
                      type={showWebhook ? 'text' : 'password'}
                      value={webhookInput}
                      onChange={(event) => {
                        setWebhookInput(event.target.value);
                        if (discordMessage) setDiscordMessage(null);
                      }}
                      placeholder={discord.configured ? 'Paste a new URL to replace the saved webhook' : 'https://discord.com/api/webhooks/…'}
                      autoComplete="off"
                      spellCheck="false"
                    />
                    <button
                      type="button"
                      className="input-toggle"
                      aria-label={showWebhook ? 'Hide webhook URL' : 'Show webhook URL'}
                      onClick={() => setShowWebhook((value) => !value)}
                    >
                      {showWebhook ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </div>
                </div>
                <div className="settings-actions">
                  <button
                    type="submit"
                    className="btn primary small"
                    disabled={discordBusy !== null || !webhookInput.trim()}
                  >
                    {discordBusy === 'save' ? <LoaderCircle size={14} className="spin" /> : <Check size={14} />}
                    {discord.configured ? 'Replace webhook' : 'Save webhook'}
                  </button>
                  {discord.configured && (
                    <button type="button" className="btn secondary small" onClick={testWebhook} disabled={discordBusy !== null}>
                      {discordBusy === 'test' ? <LoaderCircle size={14} className="spin" /> : <Send size={14} />}
                      Send test
                    </button>
                  )}
                  {discord.configured && (
                    <button type="button" className="btn danger small" onClick={removeWebhook} disabled={discordBusy !== null}>
                      {discordBusy === 'remove' ? <LoaderCircle size={14} className="spin" /> : <Trash2 size={14} />}
                      Remove
                    </button>
                  )}
                </div>
              </form>
            )}

            {discordMessage && (
              <p className={`test-result ${discordMessage.kind}`} role="status">
                {discordMessage.text}
              </p>
            )}

            <details className="settings-help">
              <summary>How to get a webhook URL</summary>
              <ol>
                <li>In Discord, open your server and go to the channel where alerts should appear.</li>
                <li>Open the channel settings, then go to Integrations → Webhooks → New Webhook.</li>
                <li>Name the webhook, copy its Webhook URL, and paste it in the field above.</li>
              </ol>
            </details>
          </section>

          <section className="settings-section" aria-labelledby="data-settings-title">
            <div className="settings-section-head">
              <span className="settings-icon data"><Wifi size={16} /></span>
              <h3 id="data-settings-title">Live market data</h3>
            </div>
            <p className="settings-desc">
              Demo mode always works. For real US stock quotes, connect an Alpaca market-data key. Crosswire loads
              recent 3-minute bars, then builds each new bar from the live trade stream.
            </p>

            {isLive ? (
              <div className={`settings-status ${state.connected ? 'on' : 'warn'}`}>
                <span className="status-dot" />
                <div>
                  <b>{state.connected ? `Live feed connected · Alpaca ${String(provider.feed || 'iex').toUpperCase()}` : 'Connecting to Alpaca…'}</b>
                  {state.connectionMessage}
                  {state.connected
                    ? '. The IEX feed is real-time, but it covers IEX trades only, not every US exchange.'
                    : ''}
                </div>
              </div>
            ) : hasCreds ? (
              <div className="settings-status warn">
                <span className="status-dot" />
                <div>
                  <b>Live feed is not active</b>
                  Crosswire is using simulated data. {fromEnv
                    ? 'Alpaca keys come from the server environment. Retry the connection below.'
                    : 'Retry with the saved keys, or clear them and stay on demo data.'}
                </div>
              </div>
            ) : (
              <div className="settings-status">
                <span className="status-dot" />
                <div>
                  <b>Demo data is active</b>
                  Prices are simulated. Add Alpaca keys to screen live US stocks.
                </div>
              </div>
            )}

            {fromEnv ? (
              <>
                <p className="settings-note">
                  Keys are set by <code>ALPACA_API_KEY</code> and <code>ALPACA_API_SECRET</code> on the server. Remove
                  them from the environment to switch back to demo data.
                </p>
                {!isLive && (
                  <div className="settings-actions">
                    <button type="button" className="btn primary small" onClick={reconnectAlpaca} disabled={alpacaBusy !== null}>
                      {alpacaBusy === 'reconnect' ? <LoaderCircle size={14} className="spin" /> : <RefreshCw size={14} />}
                      {alpacaBusy === 'reconnect' ? 'Connecting…' : 'Retry live connection'}
                    </button>
                  </div>
                )}
              </>
            ) : hasCreds ? (
              <div className="settings-actions">
                {!isLive && (
                  <button type="button" className="btn primary small" onClick={reconnectAlpaca} disabled={alpacaBusy !== null}>
                    {alpacaBusy === 'reconnect' ? <LoaderCircle size={14} className="spin" /> : <RefreshCw size={14} />}
                    {alpacaBusy === 'reconnect' ? 'Connecting…' : 'Retry live connection'}
                  </button>
                )}
                <button type="button" className="btn danger small" onClick={disconnectAlpaca} disabled={alpacaBusy !== null}>
                  {alpacaBusy === 'disconnect' ? <LoaderCircle size={14} className="spin" /> : <Trash2 size={14} />}
                  {alpacaBusy === 'disconnect' ? 'Switching…' : 'Use demo instead'}
                </button>
              </div>
            ) : (
              <form onSubmit={connectAlpaca} noValidate>
                <div className="field">
                  <label htmlFor="alpaca-key">Alpaca API key ID</label>
                  <input
                    id="alpaca-key"
                    type="text"
                    value={keyId}
                    onChange={(event) => {
                      setKeyId(event.target.value);
                      if (alpacaMessage) setAlpacaMessage(null);
                    }}
                    placeholder="PK…"
                    autoComplete="off"
                    spellCheck="false"
                  />
                </div>
                <div className="field">
                  <label htmlFor="alpaca-secret">Alpaca API secret key</label>
                  <div className="input-wrap">
                    <input
                      id="alpaca-secret"
                      type={showSecret ? 'text' : 'password'}
                      value={secret}
                      onChange={(event) => {
                        setSecret(event.target.value);
                        if (alpacaMessage) setAlpacaMessage(null);
                      }}
                      placeholder="Your secret key"
                      autoComplete="off"
                      spellCheck="false"
                    />
                    <button
                      type="button"
                      className="input-toggle"
                      aria-label={showSecret ? 'Hide secret key' : 'Show secret key'}
                      onClick={() => setShowSecret((value) => !value)}
                    >
                      {showSecret ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </div>
                </div>
                <div className="settings-actions">
                  <button type="submit" className="btn primary small" disabled={alpacaBusy !== null || !keyId.trim() || !secret.trim()}>
                    {alpacaBusy === 'connect' ? <LoaderCircle size={14} className="spin" /> : <Wifi size={14} />}
                    {alpacaBusy === 'connect' ? 'Connecting…' : 'Connect live feed'}
                  </button>
                </div>
              </form>
            )}

            {alpacaMessage && (
              <p className={`test-result ${alpacaMessage.kind}`} role="status">
                {alpacaMessage.text}
              </p>
            )}

            <p className="settings-note">
              Paper-trading API keys work. The default IEX feed is free and real-time, but it is not consolidated
              market data. Keys are stored on this server in a private settings file and are never sent back to the
              browser.{' '}
              <a href="https://alpaca.markets/" target="_blank" rel="noreferrer">
                Open Alpaca <ExternalLink size={11} />
              </a>
            </p>
          </section>

          <section className="settings-section" aria-labelledby="browser-settings-title">
            <div className="settings-section-head">
              <span className="settings-icon bell"><CircleAlert size={16} /></span>
              <h3 id="browser-settings-title">Alerts in this browser</h3>
            </div>

            <div className="toggle-row">
              <div className="toggle-copy">
                <b>Desktop notifications</b>
                <span>{notificationCopy}</span>
              </div>
              {notificationPermission === 'default' && (
                <button type="button" className="btn secondary small" onClick={onRequestNotifications}>
                  Enable
                </button>
              )}
              {notificationPermission === 'granted' && (
                <span className="permission-badge on"><Check size={12} /> On</span>
              )}
              {notificationPermission === 'denied' && <span className="permission-badge blocked">Blocked</span>}
            </div>

            <div className="toggle-row">
              <div className="toggle-copy">
                <b>Alert sound</b>
                <span>Play a short rising tone for bullish crosses and a falling tone for bearish crosses.</span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={soundOn}
                aria-label="Alert sound"
                className={`switch ${soundOn ? 'on' : ''}`}
                onClick={() => onSoundChange(!soundOn)}
              />
            </div>

            <p className="settings-note">
              Discord alerts come from the server, so they still arrive when this tab is closed. Desktop
              notifications and sound only work while this dashboard is open.
            </p>
          </section>

          <p className="drawer-foot">
            Settings apply to this Crosswire server. Webhook tokens and Alpaca secrets stay on the server and are
            masked in the browser.
          </p>
        </div>
      </section>
    </div>
  );
}
