// Client for the Transport for NSW Trip Planner APIs (Open Data Hub).
// Docs: https://opendata.transport.nsw.gov.au/developers/documentation
// All calls return the raw rapidJSON response; lib/normalize.js shapes it for the app.

const BASE = 'https://api.transport.nsw.gov.au/v1/tp/';
const COMMON = { outputFormat: 'rapidJSON', coordOutputFormat: 'EPSG:4326', version: '10.2.1.42' };

// The hub allows 5 requests a second per key; space upstream calls to stay under that.
const MIN_GAP_MS = 220;
let nextSlot = 0;
function slot() {
  const now = Date.now();
  const at = Math.max(now, nextSlot);
  nextSlot = at + MIN_GAP_MS;
  return new Promise((r) => setTimeout(r, at - now));
}

// Sydney local date (YYYYMMDD) and time (HHMM) for itdDate/itdTime.
function sydneyDateTime(epochMs) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-AU', {
      timeZone: 'Australia/Sydney', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(epochMs)).map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}${parts.month}${parts.day}`, time: `${parts.hour}${parts.minute}` };
}

function createClient(apiKey) {
  async function call(endpoint, params) {
    await slot();
    const url = new URL(endpoint, BASE);
    for (const [k, v] of Object.entries({ ...COMMON, ...params })) url.searchParams.set(k, String(v));
    const res = await fetch(url, {
      headers: { Authorization: `apikey ${apiKey}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      const err = new Error(`TfNSW ${endpoint} responded ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return res.json();
  }

  return {
    demo: false,
    stopFinder(query) {
      return call('stop_finder', { type_sf: 'any', name_sf: query, TfNSWSF: 'true', anyMaxSizeHitList: 30 });
    },
    stopsNear(lat, lon) {
      return call('coord', {
        coord: `${lon}:${lat}:EPSG:4326`, inclFilter: 1, type_1: 'STOP', radius_1: 1500, PoisOnMapMacro: 'true',
      });
    },
    trip({ from, to, when }) {
      const { date, time } = sydneyDateTime(when ?? Date.now());
      return call('trip', {
        depArrMacro: 'dep', itdDate: date, itdTime: time,
        type_origin: 'any', name_origin: from, type_destination: 'any', name_destination: to,
        calcNumberOfTrips: 8, TfNSWTR: 'true',
        // Trains (1), Metro (2) and Light Rail (4) only: exclude bus, coach, ferry, school bus.
        excludedMeans: 'checkbox', exclMOT_5: 1, exclMOT_7: 1, exclMOT_9: 1, exclMOT_11: 1,
      });
    },
  };
}

module.exports = { createClient, sydneyDateTime };
