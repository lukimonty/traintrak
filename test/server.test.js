// Runs the server in demo mode and checks the API end to end.
process.env.DEMO = '1';
const test = require('node:test');
const assert = require('node:assert/strict');
const server = require('../server');

let base;
test.before(() => new Promise((r) => server.listen(0, () => { base = `http://localhost:${server.address().port}`; r(); })));
test.after(() => server.close());
const get = async (p) => { const res = await fetch(base + p); return { status: res.status, body: await res.json() }; };

test('config reports demo mode and line colours', async () => {
  const { body } = await get('/api/config');
  assert.equal(body.demo, true);
  assert.equal(body.lines.M1.colour, '#168388');
});

test('partial station names autocomplete', async () => {
  const { body } = await get('/api/stops?q=Parra');
  assert.equal(body.stops[0].name, 'Parramatta');
});

test('trip returns at most 5 upcoming departures', async () => {
  const from = (await get('/api/stops?q=Parramatta')).body.stops[0].id;
  const to = (await get('/api/stops?q=Chatswood')).body.stops[0].id;
  const { body } = await get(`/api/trip?from=${from}&to=${to}`);
  assert.ok(body.trips.length > 0 && body.trips.length <= 5);
  for (const t of body.trips) assert.ok(t.legs.every((l) => l.mode === 'walk' || l.line.colour));
});

test('bad input is rejected', async () => {
  assert.equal((await get('/api/trip?from=../x&to=1')).status, 400);
  assert.equal((await get('/api/nearby?lat=abc&lon=1')).status, 400);
});
