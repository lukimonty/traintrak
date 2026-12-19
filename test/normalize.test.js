const test = require('node:test');
const assert = require('node:assert/strict');
const n = require('../lib/normalize');

// Shaped like a TfNSW Trip Planner rapidJSON trip response.
const t0 = Date.parse('2026-12-16T21:00:00Z');
const iso = (m) => new Date(t0 + m * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
const raw = {
  journeys: [{
    legs: [
      {
        duration: 1200, isRealtimeControlled: true, realtimeStatus: ['MONITORED'],
        origin: { id: '2150106', name: 'Parramatta Station, Platform 3, Parramatta', disassembledName: 'Platform 3', type: 'platform',
          parent: { id: '215020', name: 'Parramatta Station, Parramatta', disassembledName: 'Parramatta Station', type: 'stop' },
          departureTimePlanned: iso(5), departureTimeEstimated: iso(8) },
        destination: { name: 'Central Station, Platform 16, Sydney', disassembledName: 'Platform 16', parent: { disassembledName: 'Central Station' },
          arrivalTimePlanned: iso(25), arrivalTimeEstimated: iso(28) },
        transportation: { disassembledName: 'T1', number: 'T1 North Shore & Western Line', product: { class: 1 }, destination: { name: 'Hornsby' } },
        stopSequence: [{ name: 'Parramatta Station, Platform 3', parent: { disassembledName: 'Parramatta Station' }, departureTimeEstimated: iso(8) }],
        infos: [{ id: 'a1', subtitle: 'Trackwork', content: '<p>Buses replace&nbsp;trains</p>', priority: 'normal' }],
      },
      { duration: 240, origin: { name: 'Central Station', departureTimePlanned: iso(28) }, destination: { name: 'Central Chalmers Street Light Rail', arrivalTimePlanned: iso(32) },
        transportation: { product: { class: 100, name: 'footpath' } } },
      {
        duration: 600, isRealtimeControlled: false,
        origin: { name: 'Central Chalmers Street Light Rail, Sydney', departureTimePlanned: iso(35) },
        destination: { name: 'Randwick Light Rail, Randwick', arrivalTimePlanned: iso(45) },
        transportation: { disassembledName: 'L2', product: { class: 4 }, destination: { name: 'Randwick' } },
        infos: [{ id: 'a1', subtitle: 'Trackwork' }],
      },
    ],
  }],
};

test('trip normalises realtime, platforms, walks, alerts and colours', () => {
  const [trip] = n.trips(raw, { now: t0 });
  assert.equal(trip.status, 'late');
  assert.equal(trip.delayMin, 3);
  assert.equal(trip.platform, '3');
  assert.equal(trip.changes, 1);
  assert.equal(trip.durationMin, 37);
  assert.deepEqual(trip.modes, ['train', 'lightrail']);
  assert.equal(trip.legs[0].from, 'Parramatta');
  assert.equal(trip.legs[0].arrivalPlatform, '16');
  assert.equal(trip.legs[0].line.colour, '#F99D1C');
  assert.equal(trip.legs[1].mode, 'walk');
  assert.equal(trip.legs[2].line.colour, '#DD1E25');
  assert.equal(trip.legs[2].depEstimated, null);
  assert.equal(trip.alerts.length, 1, 'alerts de-duplicated across legs');
  assert.equal(trip.alerts[0].body, 'Buses replace trains');
});

test('departed services are dropped', () => {
  assert.equal(n.trips(raw, { now: t0 + 20 * 60_000 }).length, 0);
});

test('cancelled services are kept and marked', () => {
  const c = structuredClone(raw);
  c.journeys[0].legs[0].realtimeStatus = ['TRIP_CANCELLED'];
  assert.equal(n.trips(c, { now: t0 })[0].status, 'cancelled');
});

test('stop finder keeps rail stops only, best first', () => {
  const stops = n.stops({ locations: [
    { id: '2150', name: 'Parramatta Station, Parramatta', type: 'stop', productClasses: [1, 5], matchQuality: 900, parent: { name: 'Parramatta' } },
    { id: '9999', name: 'Parramatta Wharf, Parramatta', type: 'stop', productClasses: [9], matchQuality: 950 },
    { id: 'x', name: 'Parramatta', type: 'suburb', matchQuality: 1000 },
    { id: '2155', name: 'Parramatta Square Light Rail, Parramatta', type: 'stop', productClasses: [4], matchQuality: 800 },
  ] });
  assert.deepEqual(stops.map((s) => s.name), ['Parramatta', 'Parramatta Square Light Rail']);
  assert.deepEqual(stops[0].modes, ['train']);
});

test('nearby understands STOP_MEANS_LIST and sorts by distance', () => {
  const near = n.nearby({ locations: [
    { id: 'b', name: 'George St, Stand A', properties: { distance: 20, STOP_MEANS_LIST: '5' } },
    { id: '2000', name: 'Wynyard Station', properties: { distance: 400, STOP_MEANS_LIST: '1,5' } },
    { id: '2001', name: 'Town Hall Station', properties: { distance: 120, STOP_MEANS_LIST: '1' } },
  ] });
  assert.deepEqual(near.map((s) => s.name), ['Town Hall', 'Wynyard']);
});

test('station names drop a platform that live data puts in the name', () => {
  const name = (origin) => n.trips({ journeys: [{ legs: [{
    duration: 600, origin: { ...origin, departureTimePlanned: iso(5) },
    destination: { name: 'Central Station', arrivalTimePlanned: iso(15) },
    transportation: { disassembledName: 'T8', product: { class: 1 } },
  }] }] }, { now: t0 })[0].legs[0].from;
  assert.equal(name({ name: 'Beverly Hills Station, Platform 1', parent: { disassembledName: 'Beverly Hills Station, Platform 1' } }), 'Beverly Hills');
  assert.equal(name({ name: 'Wynyard Station, Platform 4, Sydney', disassembledName: 'Platform 4' }), 'Wynyard');
});

test('stop search names a station, not its suburb', () => {
  const [central, epping] = n.stops({ locations: [
    { id: '200060', type: 'stop', name: 'Central Station, Sydney', disassembledName: 'Central Station', isBest: true, matchQuality: 900,
      parent: { id: '95301001', name: 'Sydney', disassembledName: 'Sydney', type: 'locality' }, productClasses: [1, 2, 4] },
    { id: '212110', type: 'stop', name: 'Epping Station, Epping', parent: { name: 'Epping', type: 'locality' }, productClasses: [1, 2] },
  ] });
  assert.equal(central.name, 'Central');
  assert.equal(epping.name, 'Epping');
});
