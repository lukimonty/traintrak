// The /api routes, shared by the local server (server.js) and the Vercel functions (api/*.js).
// handle(url) resolves to { status, body, cdnSeconds }: cdnSeconds is how long a shared cache
// (Vercel's CDN) may keep the response; browsers always revalidate.
const normalize = require('./normalize');
const lines = require('../config/lines.json');

const API_KEY = process.env.TFNSW_API_KEY || '';
const DEMO = process.env.DEMO === '1' || !API_KEY;
const upstream = DEMO ? require('./demo') : require('./tfnsw').createClient(API_KEY);

// In-memory cache with in-flight de-duplication (per server or per warm function instance).
const cache = new Map();
function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.promise;
  const promise = fn();
  cache.set(key, { promise, expires: Date.now() + ttlMs });
  promise.catch(() => cache.delete(key));
  if (cache.size > 2000) for (const [k, v] of cache) if (v.expires <= Date.now()) cache.delete(k);
  return promise;
}

const ID_RE = /^[\w:.-]{1,64}$/;
const ok = (body, cdnSeconds = 0) => ({ status: 200, body, cdnSeconds });
const bad = (status, error) => ({ status, body: { error }, cdnSeconds: 0 });

async function route(url) {
  const p = url.searchParams;
  switch (url.pathname.replace(/\/+$/, '')) {
    case '/api/config':
      return ok({ demo: DEMO, lines: lines.lines, modes: lines.modes }, 300);

    case '/api/stops': {
      const q = (p.get('q') || '').trim().slice(0, 60);
      if (q.length < 2) return ok({ stops: [] });
      const stops = await cached(`stops:${q.toLowerCase()}`, 24 * 3600_000, async () => normalize.stops(await upstream.stopFinder(q)));
      return ok({ stops }, 24 * 3600);
    }

    case '/api/nearby': {
      const lat = Number(p.get('lat')); const lon = Number(p.get('lon'));
      if (!p.get('lat') || !p.get('lon') || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return bad(400, 'lat and lon required');
      // Rounded to ~100 m so nearby users share cache entries.
      const la = Number(lat.toFixed(3)); const lo = Number(lon.toFixed(3));
      const stops = await cached(`near:${la},${lo}`, 3600_000, async () => normalize.nearby(await upstream.stopsNear(la, lo)));
      return ok({ stops }, 3600);
    }

    case '/api/trip': {
      const from = p.get('from'); const to = p.get('to');
      if (!ID_RE.test(from || '') || !ID_RE.test(to || '')) return bad(400, 'from and to stop ids required');
      const whenParam = p.get('when');
      const when = whenParam ? Number(whenParam) : null;
      if (whenParam && !Number.isFinite(when)) return bad(400, 'when must be epoch milliseconds');
      // "Now" requests share a 30 s cache; future times are bucketed to the minute.
      const key = `trip:${from}:${to}:${when ? Math.floor(when / 60_000) : 'now'}`;
      const result = await cached(key, 30_000, async () => {
        const raw = await upstream.trip({ from, to, when: when || Date.now() });
        return { fetchedAt: Date.now(), trips: normalize.trips(raw, { now: when || Date.now() }) };
      });
      return ok({ ...result, demo: DEMO }, 30);
    }

    default:
      return bad(404, 'not found');
  }
}

async function handle(url) {
  try {
    return await route(url);
  } catch (err) {
    console.error(err.message);
    return err.status === 429
      ? bad(429, 'Transport for NSW rate limit reached')
      : bad(502, 'Live data is unavailable right now');
  }
}

// Writes a handle() result to a Node response (local server and Vercel functions alike).
async function respond(url, res) {
  const { status, body, cdnSeconds } = await handle(url);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-cache');
  if (cdnSeconds) res.setHeader('Vercel-CDN-Cache-Control', `max-age=${cdnSeconds}`);
  res.end(JSON.stringify(body));
}

module.exports = { handle, respond, DEMO };
