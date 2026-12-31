import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Screener } from './screener.js';

const __filename = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(__filename), '..');
const isProduction = process.env.NODE_ENV === 'production';
const port = Number(process.env.PORT || (isProduction ? 3000 : 8787));

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '32kb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

const screener = new Screener({
  dataDir: path.join(root, '.data'),
  scanIntervalMs: 5000,
});

const handle = (task) => async (req, res, next) => {
  try {
    const result = await task(req, res);
    if (result !== undefined && !res.headersSent) res.json(result);
  } catch (error) {
    if (res.headersSent) {
      next(error);
      return;
    }
    const status = Number.isInteger(error?.status) ? error.status : 500;
    res.status(status).json({ error: status === 500 ? 'Something went wrong on the server.' : error.message });
  }
};

const liveResult = (result) => {
  if (result?.ok) return { ok: true };
  const error = new Error(result?.error || 'Could not connect to Alpaca.');
  error.status = 502;
  throw error;
};

app.get('/api/health', (req, res) => {
  res.json({ ok: true, mode: screener.mode, scanIntervalMs: screener.scanIntervalMs });
});

app.get('/api/state', (req, res) => {
  res.json(screener.getState());
});

app.get('/api/stream', (req, res) => {
  res.status(200);
  res.set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  res.write('retry: 2000\n\n');
  screener.addClient(res);
  req.on('close', () => screener.removeClient(res));
});

app.post('/api/watchlist', handle(async (req) => screener.setWatchlist(req.body?.symbols)));

app.post('/api/settings/discord', handle(async (req) => screener.setDiscordWebhook(req.body?.webhookUrl)));
app.delete('/api/settings/discord', handle(async () => screener.removeDiscordWebhook()));
app.post('/api/settings/discord/test', handle(async () => screener.testDiscord()));

app.post(
  '/api/settings/alpaca',
  handle(async (req) => liveResult(await screener.connectAlpaca({ keyId: req.body?.keyId, secret: req.body?.secret }))),
);
app.post(
  '/api/settings/alpaca/reconnect',
  handle(async () => liveResult(await screener.reconnectLive())),
);
app.delete('/api/settings/alpaca', handle(async () => {
  await screener.disconnectAlpaca();
  return { ok: true };
}));

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'API route not found.' });
});

if (isProduction) {
  const dist = path.join(root, 'dist');
  app.use(express.static(dist, { index: false }));
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api')) {
      next();
      return;
    }
    res.sendFile(path.join(dist, 'index.html'));
  });
}

app.use((error, req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  const status = Number.isInteger(error?.status) ? error.status : 500;
  if (status === 500) console.error('[crosswire] Request failed:', error);
  res.status(status).json({ error: status === 500 ? 'Something went wrong on the server.' : error.message });
});

const server = app.listen(port, '0.0.0.0', () => {
  console.log(`[crosswire] API listening on http://localhost:${port}`);
  screener.initialize().catch((error) => console.error('[crosswire] Initialization failed:', error));
});

const heartbeat = setInterval(() => screener.heartbeat(), 20000);

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(heartbeat);
  server.close();
  await screener.shutdown().catch(() => {});
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
