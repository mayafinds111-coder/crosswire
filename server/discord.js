const WEBHOOK_HOST = /^(?:(?:canary|ptb)\.)?discord(?:app)?\.com$/i;
const WEBHOOK_PATH = /^\/api\/(?:v\d+\/)?webhooks\/\d+\/[\w-]+\/?$/;

/** How many Discord alert messages to keep. Older alert messages are deleted. */
export const DISCORD_HISTORY_LIMIT = 50;

function webhookBase(webhookUrl) {
  return webhookUrl.trim().replace(/[?#].*$/, '').replace(/\/+$/, '');
}

/** Accept only real Discord webhook URLs. This also prevents the server from posting to arbitrary hosts. */
export function isDiscordWebhookUrl(value) {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' && WEBHOOK_HOST.test(url.hostname) && WEBHOOK_PATH.test(url.pathname);
  } catch {
    return false;
  }
}

/** Show that a webhook exists without returning its token to the browser. */
export function maskWebhook(url) {
  try {
    const parsed = new URL(url);
    const parts = parsed.pathname.split('/').filter(Boolean);
    const id = parts[parts.length - 2] || '••••';
    return `${parsed.origin}/api/webhooks/${id}/••••••••`;
  } catch {
    return '••••••••';
  }
}

function formatPrice(value) {
  if (!Number.isFinite(value)) return '—';
  return `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatAlertTime(value) {
  if (!Number.isFinite(value)) return null;
  const clock = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(value));
  return `${clock} ET`;
}

/** Box color follows the market trend for the day. */
export const TREND_COLOR_UP = 0x57f287;
export const TREND_COLOR_DOWN = 0xed4245;
export const TREND_COLOR_FLAT = 0x99aab5;

/** Green for Up, red for Down, gray for Flat and for no data. */
export function alertColor(marketTrend) {
  const trend = typeof marketTrend?.label === 'string' ? marketTrend.label.trim().toLowerCase() : '';
  if (trend === 'up') return TREND_COLOR_UP;
  if (trend === 'down') return TREND_COLOR_DOWN;
  return TREND_COLOR_FLAT;
}

/** Shown at the bottom of every alert box. */
export const ALERT_DISCLAIMER = 'This is not financial advice, trade at your own risk';

/**
 * Each alert is one colored box (Discord embed):
 *   title "AAPL — EMA 9 crossed above VWAP — $278.42" (or "EMA 9 crossed below VWAP")
 *   box color = market trend for the day: green Up, red Down, gray Flat.
 * Under the title: the trigger time in New York time ("9:32 AM ET"), and
 * when the daily market trend has a label (Up, Down, Flat), one more short
 * line: "Market today: Down".
 */
export function buildAlertPayload(alert, marketTrend) {
  const bullish = alert.direction === 'bullish';
  const cross = bullish ? 'EMA 9 crossed above VWAP' : 'EMA 9 crossed below VWAP';
  const lines = [];
  const timeLabel = formatAlertTime(alert.at);
  if (timeLabel) lines.push(timeLabel);
  const trendLabel = typeof marketTrend?.label === 'string' ? marketTrend.label.trim() : '';
  if (trendLabel && trendLabel !== 'No data') lines.push(`Market today: ${trendLabel}`);
  const embed = {
    title: `${alert.symbol} — ${cross} — ${formatPrice(alert.price)}`,
    color: alertColor(marketTrend),
  };
  if (lines.length) embed.description = lines.join('\n');
  embed.footer = { text: ALERT_DISCLAIMER };
  return {
    username: 'Crosswire Screener',
    allowed_mentions: { parse: [] },
    embeds: [embed],
  };
}

export function buildTestPayload() {
  return {
    username: 'Crosswire Screener',
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: '✅ Crosswire test alert — EMA 9 crossed above VWAP',
        description:
          'Your Discord webhook works. Each alert says when EMA 9 crossed above or below VWAP. The box color follows the market trend for the day: green for Up, red for Down, gray for Flat.\nExample: **AAPL — EMA 9 crossed above VWAP — $278.42** / 9:32 AM ET / Market today: Down',
        color: 0x9fe870,
        fields: [
          { name: 'Screen cadence', value: 'Every 5 seconds', inline: true },
          { name: 'Signal', value: 'EMA 9 × VWAP crossover', inline: true },
          { name: 'Chart', value: '3-minute bars', inline: true },
        ],
        footer: { text: ALERT_DISCLAIMER },
        timestamp: new Date().toISOString(),
      },
    ],
  };
}

function friendlyDiscordError(status, data) {
  if (status === 429) return 'Discord is rate limiting the webhook.';
  if (401 === status || status === 403) return 'Discord rejected the webhook (HTTP ' + status + '). Check that it still exists.';
  if (status === 404) return 'Discord webhook not found (HTTP 404). It may have been deleted.';
  if (status === 400) return 'Discord rejected the alert payload (HTTP 400).';
  const message = data && typeof data.message === 'string' ? data.message : '';
  return `Discord returned HTTP ${status}${message ? `: ${message}` : '.'}`;
}

async function postToDiscord(webhookUrl, payload) {
  let response;
  try {
    // wait=true makes Discord return the new message, so we get its id for cleanup.
    response = await fetch(`${webhookBase(webhookUrl)}?wait=true`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000),
    });
  } catch (error) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    return { ok: false, status: 0, error: timedOut ? 'Discord request timed out.' : 'Could not reach Discord.' };
  }

  if (response.ok) {
    let messageId = null;
    try {
      const data = await response.json();
      if (data && typeof data.id === 'string' && /^\d+$/.test(data.id)) messageId = data.id;
    } catch {
      // 204 or empty body: the message posted, but without an id.
    }
    return { ok: true, status: response.status, messageId };
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    // Discord sometimes returns an empty or non-JSON error body.
  }
  const retryAfter = data && Number.isFinite(data.retry_after) ? data.retry_after : null;
  return { ok: false, status: response.status, error: friendlyDiscordError(response.status, data), retryAfter };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Delete one message the webhook posted. A 404 means it is already gone. */
export async function deleteDiscordMessage(webhookUrl, messageId) {
  if (typeof messageId !== 'string' || !/^\d+$/.test(messageId)) {
    return { ok: false, status: 0, error: 'Invalid message id.' };
  }
  let response;
  try {
    response = await fetch(`${webhookBase(webhookUrl)}/messages/${messageId}`, {
      method: 'DELETE',
      signal: AbortSignal.timeout(10000),
    });
  } catch (error) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    return { ok: false, status: 0, error: timedOut ? 'Discord request timed out.' : 'Could not reach Discord.' };
  }
  if (response.ok || response.status === 404) return { ok: true, status: response.status };
  return { ok: false, status: response.status, error: 'Discord did not delete the old message.' };
}

/** Post a webhook with a short retry for rate limits, network errors and Discord 5xx responses. */
export async function deliverToDiscord(webhookUrl, payload, { attempts = 3 } = {}) {
  let last = { ok: false, error: 'Discord did not accept the message.' };

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let result;
    try {
      result = await postToDiscord(webhookUrl, payload);
    } catch {
      result = { ok: false, status: 0, error: 'Could not reach Discord.' };
    }
    if (result.ok) return result;
    last = result;

    const retryable = result.status === 0 || result.status === 429 || result.status >= 500;
    if (!retryable || attempt === attempts - 1) break;

    const waitMs =
      result.status === 429
        ? Math.min(Math.max((result.retryAfter || 1) * 1000, 250), 4000)
        : 350 * (attempt + 1);
    await sleep(waitMs);
  }
  return last;
}
