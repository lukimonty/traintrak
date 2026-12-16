// Train Tracker server: serves the web app and proxies the TfNSW Trip Planner APIs,
// keeping the API key off the client and caching responses for 30 seconds.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const normalize = require('./lib/normalize');
const lines = require('./config/lines.json');

const PORT = Number(process.env.PORT) || 3000;
const API_KEY = process.env.TFNSW_API_KEY || '';
const DEMO = process.env.DEMO === '1' || !API_KEY;
const upstream = DEMO ? require('./lib/demo') : require('./lib/tfnsw').createClient(API_KEY);

const PUBLIC = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png',
};

// ---- cache with in-flight de-duplication ----
const cache = new Map();
async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.promise;
  const promise = fn();
  cache.set(key, { promise, expires: Date.now() + ttlMs });
  promise.catch(() => cache.delete(key));
  if (cache.size > 2000) for (const [k, v] of cache) if (v.expires <= Date.now()) cache.delete(k);
  return promise;
}

function send(res, status, body, headers = {}) {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
  res.end(data);
}

const ID_RE = /^[\w:.-]{1,64}$/;

async function api(url, res) {
  const p = url.searchParams;
  switch (url.pathname) {
    case '/api/config':
      return send(res, 200, { demo: DEMO, lines: lines.lines, modes: lines.modes });

    case '/api/stops': {
      const q = (p.get('q') || '').trim().slice(0, 60);
      if (q.length < 2) return send(res, 200, { stops: [] });
      const stops = await cached(`stops:${q.toLowerCase()}`, 24 * 3600_000, async () => normalize.stops(await upstream.stopFinder(q)));
      return send(res, 200, { stops });
    }

    case '/api/nearby': {
      const lat = Number(p.get('lat')); const lon = Number(p.get('lon'));
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return send(res, 400, { error: 'lat and lon required' });
      // Round to ~100 m so nearby users share cache entries.
      const key = `near:${lat.toFixed(3)},${lon.toFixed(3)}`;
      const stops = await cached(key, 3600_000, async () => normalize.nearby(await upstream.stopsNear(Number(lat.toFixed(3)), Number(lon.toFixed(3)))));
      return send(res, 200, { stops });
    }

    case '/api/trip': {
      const from = p.get('from'); const to = p.get('to');
      if (!ID_RE.test(from || '') || !ID_RE.test(to || '')) return send(res, 400, { error: 'from and to stop ids required' });
      const whenParam = p.get('when');
      const when = whenParam ? Number(whenParam) : null;
      if (whenParam && !Number.isFinite(when)) return send(res, 400, { error: 'when must be epoch milliseconds' });
      // "Now" requests share a 30 s cache; future times are bucketed to the minute.
      const key = `trip:${from}:${to}:${when ? Math.floor(when / 60_000) : 'now'}`;
      const result = await cached(key, 30_000, async () => {
        const raw = await upstream.trip({ from, to, when: when || Date.now() });
        return { fetchedAt: Date.now(), trips: normalize.trips(raw, { now: when || Date.now() }) };
      });
      return send(res, 200, { ...result, demo: DEMO });
    }

    default:
      return send(res, 404, { error: 'not found' });
  }
}

function serveStatic(url, res) {
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) return send(res, 403, { error: 'forbidden' });
  fs.readFile(file, (err, data) => {
    if (err) {
      // SPA fallback for unknown paths without an extension.
      if (!path.extname(rel)) return serveStatic(new URL('/', url), res);
      return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
    }
    const ext = path.extname(file);
    const noCache = ext === '.html' || rel === '/sw.js';
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': noCache ? 'no-cache' : 'public, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'method not allowed' });
  if (url.pathname.startsWith('/api/')) {
    try {
      await api(url, res);
    } catch (err) {
      console.error(err.message);
      const status = err.status === 429 ? 429 : 502;
      send(res, status, { error: status === 429 ? 'Transport for NSW rate limit reached' : 'Live data is unavailable right now' });
    }
    return;
  }
  serveStatic(url, res);
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`Train Tracker on http://localhost:${PORT} ${DEMO ? '(DEMO data — set TFNSW_API_KEY for live times)' : '(live TfNSW data)'}`);
  });
}

module.exports = server;
