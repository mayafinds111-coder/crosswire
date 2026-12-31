const WEBHOOK_HOST = /^(?:(?:canary|ptb)\.)?discord(?:app)?\.com$/i;
const WEBHOOK_PATH = /^\/api\/(?:v\d+\/)?webhooks\/\d+\/[\w-]+\/?$/;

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

/**
 * The Discord alert is one short line so it is quick to read and act on:
 *   bullish cross -> "AAPL — EMA crossed above VWAP — Buy at $278.42"
 *   bearish cross -> "AAPL — EMA crossed below VWAP — Sell at $278.42"
 */
export function buildAlertPayload(alert) {
  const bullish = alert.direction === 'bullish';
  const action = bullish ? 'Buy' : 'Sell';
  const cross = bullish ? 'EMA 9 crossed above VWAP' : 'EMA 9 crossed below VWAP';
  return {
    username: 'Crosswire Screener',
    allowed_mentions: { parse: [] },
    content: `${alert.symbol} — ${cross} — ${action} at ${formatPrice(alert.price)}`,
  };
}

export function buildTestPayload() {
  return {
    username: 'Crosswire Screener',
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: '✅ Crosswire test alert',
        description:
          'Your Discord webhook works. Each EMA 9 × VWAP cross will post as one short line:\n**AAPL — EMA 9 crossed above VWAP — Buy at $278.42** for a bullish cross, or **AAPL — EMA 9 crossed below VWAP — Sell at $278.42** for a bearish cross.',
        color: 0x9fe870,
        fields: [
          { name: 'Screen cadence', value: 'Every 5 seconds', inline: true },
          { name: 'Signal', value: 'EMA 9 × VWAP crossover', inline: true },
          { name: 'Chart', value: '3-minute bars', inline: true },
        ],
        footer: { text: 'Crosswire · Test notification' },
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
    response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000),
    });
  } catch (error) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    return { ok: false, status: 0, error: timedOut ? 'Discord request timed out.' : 'Could not reach Discord.' };
  }

  if (response.ok) return { ok: true, status: response.status };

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
