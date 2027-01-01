import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  TREND_COLOR_DOWN,
  TREND_COLOR_FLAT,
  TREND_COLOR_UP,
  alertColor,
  buildAlertPayload,
  buildTestPayload,
  deleteDiscordMessage,
  deliverToDiscord,
  formatAlertTime,
  isDiscordWebhookUrl,
  maskWebhook,
} from './discord.js';

const VALID_WEBHOOK = 'https://discord.com/api/webhooks/123456789012345678/abcDEF_-123xyz';

const sampleAlert = {
  id: 'alert-1',
  symbol: 'AAPL',
  name: 'Apple',
  direction: 'bullish',
  price: 278.42,
  ema: 278.11,
  vwap: 277.9,
  spread: 0.21,
  spreadPct: 0.0756,
  at: Date.UTC(2026, 11, 30, 18, 30, 0),
};

test('webhook validation accepts Discord webhook URLs and rejects other hosts', () => {
  assert.equal(isDiscordWebhookUrl(VALID_WEBHOOK), true);
  assert.equal(isDiscordWebhookUrl('https://discordapp.com/api/webhooks/123456/abcDEF'), true);
  assert.equal(isDiscordWebhookUrl('https://canary.discord.com/api/webhooks/123456/abcDEF'), true);
  assert.equal(isDiscordWebhookUrl('https://discord.com/api/v10/webhooks/123456/abcDEF'), true);
  assert.equal(isDiscordWebhookUrl('http://discord.com/api/webhooks/123456/abcDEF'), false);
  assert.equal(isDiscordWebhookUrl('https://discord.com.evil.test/api/webhooks/123456/abcDEF'), false);
  assert.equal(isDiscordWebhookUrl('https://example.com/api/webhooks/123456/abcDEF'), false);
  assert.equal(isDiscordWebhookUrl('https://discord.com/api/webhooks/not-an-id/abcDEF'), false);
  assert.equal(isDiscordWebhookUrl('not a url'), false);
  assert.equal(isDiscordWebhookUrl(''), false);
});

test('masked webhook keeps the id but never the token', () => {
  const masked = maskWebhook(VALID_WEBHOOK);
  assert.equal(masked, 'https://discord.com/api/webhooks/123456789012345678/••••••••');
  assert.equal(masked.includes('abcDEF_-123xyz'), false);
});

test('bullish cross alert is one box with title, time and price', () => {
  const payload = buildAlertPayload(sampleAlert);
  assert.deepEqual(payload, {
    username: 'Crosswire Screener',
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: 'AAPL — EMA 9 crossed above VWAP — $278.42',
        color: 0x99aab5,
        description: '1:30 PM ET',
        footer: { text: 'This is not financial advice, trade at your own risk' },
      },
    ],
  });
  assert.equal(payload.content, undefined);
});

test('bearish cross alert says crossed below and the price', () => {
  const payload = buildAlertPayload({
    ...sampleAlert,
    direction: 'bearish',
    price: 100.2,
    ema: 100.1,
    vwap: 100.5,
  });
  assert.equal(payload.embeds[0].title, 'AAPL — EMA 9 crossed below VWAP — $100.20');
  assert.equal(payload.embeds[0].description, '1:30 PM ET');
  assert.equal(payload.content, undefined);
});

test('box color follows the market trend for the day', () => {
  const bullish = { ...sampleAlert, direction: 'bullish' };
  const bearish = { ...sampleAlert, direction: 'bearish' };
  const cases = [
    ['Up', 0x57f287],
    ['Down', 0xed4245],
    ['Flat', 0x99aab5],
    ['No data', 0x99aab5],
    ['', 0x99aab5],
  ];
  for (const [label, color] of cases) {
    assert.equal(buildAlertPayload(bullish, { label }).embeds[0].color, color);
    assert.equal(buildAlertPayload(bearish, { label }).embeds[0].color, color);
    assert.equal(alertColor({ label }), color);
  }
  assert.equal(alertColor(undefined), 0x99aab5);
  assert.equal(TREND_COLOR_UP, 0x57f287);
  assert.equal(TREND_COLOR_DOWN, 0xed4245);
  assert.equal(TREND_COLOR_FLAT, 0x99aab5);
});

test('alert price keeps the thousands separator for high-priced stocks', () => {
  const payload = buildAlertPayload({ ...sampleAlert, symbol: 'NFLX', direction: 'bullish', price: 1089.07 });
  assert.equal(payload.embeds[0].title, 'NFLX — EMA 9 crossed above VWAP — $1,089.07');
});

test('alert shows the trigger time in New York time', () => {
  assert.equal(formatAlertTime(Date.UTC(2026, 11, 31, 14, 32, 0)), '9:32 AM ET');
  assert.equal(formatAlertTime(Date.UTC(2026, 6, 15, 13, 5, 0)), '9:05 AM ET');
  assert.equal(formatAlertTime(undefined), null);
});

test('alert adds one short market trend line inside the box', () => {
  const payload = buildAlertPayload(sampleAlert, { direction: 'down', label: 'Down' });
  assert.equal(payload.embeds[0].title, 'AAPL — EMA 9 crossed above VWAP — $278.42');
  assert.equal(payload.embeds[0].description, '1:30 PM ET\nMarket today: Down');
  assert.equal(payload.embeds[0].color, 0xed4245);
});

test('alert leaves out the market trend line when there is no data', () => {
  assert.equal(buildAlertPayload(sampleAlert, { direction: 'flat', label: 'No data' }).embeds[0].description, '1:30 PM ET');
  assert.equal(
    buildAlertPayload(sampleAlert, { direction: 'flat', label: 'Flat' }).embeds[0].description,
    '1:30 PM ET\nMarket today: Flat',
  );
});

test('delivery posts the payload and retries a Discord 5xx response', async () => {
  let calls = 0;
  let received = null;
  let receivedContentType = '';
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      calls += 1;
      if (calls === 1) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'temporary failure' }));
        return;
      }
      received = JSON.parse(body);
      receivedContentType = req.headers['content-type'];
      res.writeHead(204);
      res.end();
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const result = await deliverToDiscord(`http://127.0.0.1:${port}/webhook`, buildTestPayload(), { attempts: 3 });
    assert.equal(result.ok, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  assert.equal(calls, 2);
  assert.equal(receivedContentType, 'application/json');
  assert.equal(received.username, 'Crosswire Screener');
  assert.match(received.embeds[0].title, /Crosswire test alert/);
});

test('test alert shows the cross wording and the disclaimer at the bottom', () => {
  const embed = buildTestPayload().embeds[0];
  assert.equal(embed.title, '✅ Crosswire test alert — EMA 9 crossed above VWAP');
  assert.equal(embed.footer.text, 'This is not financial advice, trade at your own risk');
});

test('delivery asks Discord to return the new message and keeps its id', async () => {
  let method = '';
  let path = '';
  const server = http.createServer((req, res) => {
    method = req.method;
    path = req.url;
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: '987654321', content: 'AAPL — crossed above — $278.42' }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const result = await deliverToDiscord(`http://127.0.0.1:${port}/webhook`, buildAlertPayload(sampleAlert));
    assert.equal(result.ok, true);
    assert.equal(result.messageId, '987654321');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  assert.equal(method, 'POST');
  assert.equal(path, '/webhook?wait=true');
});

test('old message delete uses the webhook delete endpoint and accepts 404 as already gone', async () => {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    req.resume();
    req.on('end', () => {
      if (req.url.endsWith('/messages/222')) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'Unknown Message' }));
        return;
      }
      res.writeHead(204);
      res.end();
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const deleted = await deleteDiscordMessage(`http://127.0.0.1:${port}/webhook`, '111');
    const gone = await deleteDiscordMessage(`http://127.0.0.1:${port}/webhook`, '222');
    const invalid = await deleteDiscordMessage(`http://127.0.0.1:${port}/webhook`, '../bad');
    assert.equal(deleted.ok, true);
    assert.equal(gone.ok, true);
    assert.equal(invalid.ok, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  assert.deepEqual(seen, ['DELETE /webhook/messages/111', 'DELETE /webhook/messages/222']);
});

test('delivery reports a rejected webhook without retrying a 4xx', async () => {
  let calls = 0;
  const server = http.createServer((req, res) => {
    calls += 1;
    req.resume();
    req.on('end', () => {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'Unknown Webhook' }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const result = await deliverToDiscord(`http://127.0.0.1:${port}/webhook`, buildTestPayload(), { attempts: 3 });
    assert.equal(result.ok, false);
    assert.match(result.error, /webhook not found/i);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  assert.equal(calls, 1);
});
