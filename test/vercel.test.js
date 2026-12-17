// The Vercel functions answer like the local server, with CDN cache headers.
process.env.DEMO = '1';
const test = require('node:test');
const assert = require('node:assert/strict');

function call(route, url) {
  const handler = require(`../api/${route}`);
  return new Promise((resolve) => {
    const headers = {};
    const res = {
      statusCode: 200,
      setHeader: (k, v) => { headers[k.toLowerCase()] = v; },
      end: (data) => resolve({ status: res.statusCode, headers, body: JSON.parse(data) }),
    };
    handler({ url, method: 'GET', headers: {} }, res);
  });
}

test('each route has a function and they work together', async () => {
  const config = await call('config', '/api/config');
  assert.equal(config.body.demo, true);
  const from = (await call('stops', '/api/stops?q=Parra')).body.stops[0];
  const to = (await call('stops', '/api/stops?q=Chatswood')).body.stops[0];
  assert.equal(from.name, 'Parramatta');
  const trip = await call('trip', `/api/trip?from=${from.id}&to=${to.id}`);
  assert.equal(trip.status, 200);
  assert.ok(trip.body.trips.length > 0);
  assert.equal(trip.headers['vercel-cdn-cache-control'], 'max-age=30');
  assert.equal(trip.headers['cache-control'], 'no-cache');
  const near = await call('nearby', '/api/nearby?lat=-33.87&lon=151.207');
  assert.ok(near.body.stops.length > 0);
});

test('errors are not cached', async () => {
  const r = await call('trip', '/api/trip?from=bad/id&to=x');
  assert.equal(r.status, 400);
  assert.equal(r.headers['vercel-cdn-cache-control'], undefined);
});
