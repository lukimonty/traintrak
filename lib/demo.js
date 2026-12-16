// Demo upstream: a small, made-up slice of the Sydney network that answers with the same
// rapidJSON shapes as the real Trip Planner APIs, so the whole app (normaliser included)
// runs without an API key. Times and delays are invented. Never presented as live data.

const MIN = 60_000;

// mode: 1 train, 2 metro, 4 light rail. hop = minutes between stops, headway in minutes.
const LINES = [
  { code: 'T1', name: 'T1 North Shore & Western Line', cls: 1, hop: 3, headway: 8,
    stops: ['Penrith', 'Blacktown', 'Parramatta', 'Strathfield', 'Burwood', 'Redfern', 'Central', 'Town Hall', 'Wynyard', 'North Sydney', 'Chatswood', 'Hornsby'] },
  { code: 'T2', name: 'T2 Leppington & Inner West Line', cls: 1, hop: 3, headway: 10,
    stops: ['Parramatta', 'Granville', 'Lidcombe', 'Strathfield', 'Burwood', 'Ashfield', 'Redfern', 'Central', 'Town Hall', 'Wynyard', 'Circular Quay', 'St James', 'Museum'] },
  { code: 'T4', name: 'T4 Eastern Suburbs & Illawarra Line', cls: 1, hop: 3, headway: 7,
    stops: ['Bondi Junction', 'Edgecliff', 'Kings Cross', 'Martin Place', 'Town Hall', 'Central', 'Redfern', 'Sydenham', 'Wolli Creek', 'Hurstville', 'Sutherland'] },
  { code: 'T8', name: 'T8 Airport & South Line', cls: 1, hop: 3, headway: 10,
    stops: ['Museum', 'St James', 'Circular Quay', 'Wynyard', 'Town Hall', 'Central', 'Green Square', 'Mascot', 'Domestic Airport', 'International Airport', 'Wolli Creek', 'Revesby', 'Campbelltown'] },
  { code: 'M1', name: 'M1 Metro North West & Bankstown Line', cls: 2, hop: 2, headway: 4,
    stops: ['Tallawong', 'Rouse Hill', 'Castle Hill', 'Epping', 'Macquarie Park', 'Chatswood', 'Crows Nest', 'Victoria Cross', 'Barangaroo', 'Martin Place', 'Gadigal', 'Central', 'Waterloo', 'Sydenham'] },
  { code: 'L1', name: 'L1 Dulwich Hill Line', cls: 4, hop: 2, headway: 10,
    stops: ['Central Grand Concourse Light Rail', 'Capitol Square Light Rail', "Paddy's Markets Light Rail", 'Exhibition Centre Light Rail', 'Pyrmont Bay Light Rail', 'The Star Light Rail', 'Fish Market Light Rail', 'Lilyfield Light Rail', 'Leichhardt North Light Rail', 'Dulwich Hill Light Rail'] },
  { code: 'L2', name: 'L2 Randwick Line', cls: 4, hop: 2, headway: 8,
    stops: ['Circular Quay Light Rail', 'Bridge Street Light Rail', 'Wynyard Light Rail', 'QVB Light Rail', 'Town Hall Light Rail', 'Chinatown Light Rail', 'Haymarket Light Rail', 'Central Chalmers Street Light Rail', 'Surry Hills Light Rail', 'Moore Park Light Rail', 'Royal Randwick Light Rail', 'Randwick Light Rail'] },
];

// Walking connections between stops that are separate in the data but close on foot (minutes).
const WALKS = [
  ['Central', 'Central Grand Concourse Light Rail', 3],
  ['Central', 'Central Chalmers Street Light Rail', 4],
  ['Town Hall', 'Town Hall Light Rail', 3],
  ['Wynyard', 'Wynyard Light Rail', 3],
  ['Circular Quay', 'Circular Quay Light Rail', 2],
];

const ALERTS = {
  T4: [{ id: 'demo-t4-trackwork', priority: 'normal', subtitle: 'Trackwork this weekend (demo)',
    content: '<p>Demo alert: buses replace trains between Central and Bondi Junction on Saturday and Sunday. Allow extra travel time.</p>' }],
  L2: [{ id: 'demo-l2-lift', priority: 'low', subtitle: 'Lift out of service at Moore Park (demo)',
    content: '<p>Demo alert: the lift at Moore Park is out of service. Use the ramp at the Driver Avenue entrance.</p>' }],
};

// Stops, with coordinates spread around the CBD (rough, for nearest-station demo only).
const COORDS = {
  Central: [-33.8832, 151.2063], 'Town Hall': [-33.8731, 151.2066], Wynyard: [-33.8659, 151.2058],
  'Circular Quay': [-33.8614, 151.2107], 'Martin Place': [-33.8677, 151.2119], Redfern: [-33.8917, 151.1987],
  Parramatta: [-33.8172, 151.0044], Chatswood: [-33.7969, 151.1810], 'North Sydney': [-33.8404, 151.2073],
  'Bondi Junction': [-33.8915, 151.2478], Strathfield: [-33.8716, 151.0943], Epping: [-33.7726, 151.0820],
};
const stopIndex = new Map();
for (const line of LINES) for (const name of line.stops) {
  if (!stopIndex.has(name)) stopIndex.set(name, { id: `demo-${stopIndex.size + 1}`, name, classes: new Set(), lines: [] });
  const s = stopIndex.get(name);
  s.classes.add(line.cls);
  s.lines.push(line.code);
}
const stopsById = new Map([...stopIndex.values()].map((s) => [s.id, s]));

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  // murmur3 finaliser so near-identical keys still spread out
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function stopRef(name, platform, times = {}) {
  const s = stopIndex.get(name);
  const display = name.replace(/ Light Rail$/, '');
  const suffix = s.classes.has(4) && s.classes.size === 1 ? ' Light Rail' : ' Station';
  return {
    id: platform ? `${s.id}-p${platform}` : s.id,
    name: platform ? `${display}${suffix}, Platform ${platform}` : `${display}${suffix}`,
    disassembledName: platform ? `Platform ${platform}` : `${display}${suffix}`,
    type: platform ? 'platform' : 'stop',
    parent: { id: s.id, name: `${display}${suffix}, Sydney`, disassembledName: `${display}${suffix}`, type: 'stop' },
    coord: COORDS[name] || [-33.87, 151.2],
    ...times,
  };
}

// ---- stop_finder ----
function stopFinder(query) {
  const q = query.toLowerCase().trim();
  const locations = [];
  for (const s of stopIndex.values()) {
    const n = s.name.toLowerCase();
    const words = n.split(/\s+/);
    let quality = 0;
    if (n.startsWith(q)) quality = 1000;
    else if (words.some((w) => w.startsWith(q))) quality = 800;
    else if (n.includes(q)) quality = 500;
    if (!quality) continue;
    const ref = stopRef(s.name);
    locations.push({ ...ref, type: 'stop', matchQuality: quality - n.length, productClasses: [...s.classes], modes: [...s.classes] });
  }
  locations.sort((a, b) => b.matchQuality - a.matchQuality);
  return Promise.resolve({ version: 'demo', locations: locations.slice(0, 20) });
}

// ---- coord (stops near a point) ----
function stopsNear(lat, lon) {
  const locations = Object.entries(COORDS).map(([name, [la, lo]]) => {
    const dx = (lo - lon) * 92_000; const dy = (la - lat) * 111_000;
    const s = stopIndex.get(name);
    return { ...stopRef(name), productClasses: [...s.classes], properties: { distance: Math.round(Math.hypot(dx, dy)), STOP_MEANS_LIST: [...s.classes].join(',') } };
  }).sort((a, b) => a.properties.distance - b.properties.distance);
  return Promise.resolve({ version: 'demo', locations: locations.slice(0, 10) });
}

// ---- trip ----
function walkPartners(name) {
  const out = [[name, 0]];
  for (const [a, b, m] of WALKS) {
    if (a === name) out.push([b, m]);
    if (b === name) out.push([a, m]);
  }
  return out;
}

// Route plans with the fewest changes (max two), as lists of { line, from, to } or { walk, from, to, mins }.
function plans(origin, dest) {
  const results = [];
  const linesAt = (stop) => LINES.filter((l) => l.stops.includes(stop));
  const seq = (line, from, to) => ({ line, from, to });
  // Direct.
  for (const l of linesAt(origin)) if (l.stops.includes(dest) && origin !== dest) results.push([seq(l, origin, dest)]);
  if (results.length) return results;
  // One change (possibly with a short walk).
  for (const l1 of linesAt(origin)) for (const x of l1.stops) {
    if (x === origin) continue;
    for (const [y, walk] of walkPartners(x)) for (const l2 of linesAt(y)) {
      if (l2 === l1 || !l2.stops.includes(dest) || y === dest) continue;
      const p = [seq(l1, origin, x)];
      if (walk) p.push({ walk: true, from: x, to: y, mins: walk });
      p.push(seq(l2, y, dest));
      results.push(p);
    }
  }
  if (results.length) return results;
  // Two changes.
  for (const l1 of linesAt(origin)) for (const x of l1.stops) for (const [y, w1] of walkPartners(x)) for (const l2 of linesAt(y)) {
    if (l2 === l1 || x === origin) continue;
    for (const x2 of l2.stops) for (const [y2, w2] of walkPartners(x2)) for (const l3 of linesAt(y2)) {
      if (l3 === l2 || l3 === l1 || !l3.stops.includes(dest) || x2 === y) continue;
      const p = [seq(l1, origin, x)];
      if (w1) p.push({ walk: true, from: x, to: y, mins: w1 });
      p.push(seq(l2, y, x2));
      if (w2) p.push({ walk: true, from: x2, to: y2, mins: w2 });
      p.push(seq(l3, y2, dest));
      results.push(p);
    }
  }
  return results;
}

// Next service on `line` leaving stop `from` towards `to` at or after `t` (ms).
function nextService(line, from, to, t) {
  const i = line.stops.indexOf(from); const j = line.stops.indexOf(to);
  const forward = j > i;
  const pos = forward ? i : line.stops.length - 1 - i;
  const offset = Math.floor(hash(line.code + forward) * line.headway);
  const tMin = t / MIN;
  const k = Math.ceil((tMin - offset - pos * line.hop) / line.headway);
  const startMin = k * line.headway + offset; // departure from terminus
  const r = hash(`${line.code}|${forward}|${k}`);
  const cancelled = r < 0.02;
  const delay = r < 0.65 ? 0 : r < 0.9 ? 1 + Math.floor((r - 0.65) * 12) : 4 + Math.floor((r - 0.9) * 60);
  const stopTimes = [];
  const lo = Math.min(i, j); const hi = Math.max(i, j);
  const order = forward ? [...Array(hi - lo + 1).keys()].map((n) => lo + n) : [...Array(hi - lo + 1).keys()].map((n) => hi - n);
  for (const idx of order) {
    const p = forward ? idx : line.stops.length - 1 - idx;
    const planned = (startMin + p * line.hop) * MIN;
    stopTimes.push({ name: line.stops[idx], planned, est: planned + delay * MIN });
  }
  return { k, forward, cancelled, delay, stopTimes, towards: forward ? line.stops.at(-1) : line.stops[0] };
}

function iso(ms) { return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z'); }

function platformFor(line, stop, forward) {
  if (line.cls === 4) return null;
  if (line.cls === 2) return forward ? 1 : 2;
  return 1 + Math.floor(hash(`${line.code}${stop}${forward}`) * 6);
}

function buildJourney(plan, depart) {
  let t = depart;
  const legs = [];
  for (const step of plan) {
    if (step.walk) {
      const end = t + step.mins * MIN;
      legs.push({
        duration: step.mins * 60,
        origin: stopRef(step.from, null, { departureTimePlanned: iso(t), departureTimeEstimated: iso(t) }),
        destination: stopRef(step.to, null, { arrivalTimePlanned: iso(end), arrivalTimeEstimated: iso(end) }),
        transportation: { product: { class: 100, name: 'footpath', iconId: 100 } },
        isRealtimeControlled: false,
      });
      t = end;
      continue;
    }
    let svc = nextService(step.line, step.from, step.to, t);
    // Skip cancelled services after the first leg; first leg shows them so users see the state.
    while (legs.length && svc.cancelled) svc = nextService(step.line, step.from, step.to, svc.stopTimes[0].planned + MIN);
    const first = svc.stopTimes[0]; const last = svc.stopTimes.at(-1);
    const plat = (stop) => platformFor(step.line, stop, svc.forward);
    legs.push({
      duration: Math.round((last.est - first.est) / 1000),
      isRealtimeControlled: true,
      realtimeStatus: svc.cancelled ? ['TRIP_CANCELLED'] : ['MONITORED'],
      origin: stopRef(first.name, plat(first.name), { departureTimePlanned: iso(first.planned), departureTimeEstimated: iso(first.est) }),
      destination: stopRef(last.name, plat(last.name), { arrivalTimePlanned: iso(last.planned), arrivalTimeEstimated: iso(last.est) }),
      transportation: {
        id: `demo:${step.line.code}:${svc.forward}:${svc.k}`,
        name: `Sydney ${step.line.cls === 1 ? 'Trains' : step.line.cls === 2 ? 'Metro' : 'Light Rail'} Network ${step.line.name}`,
        disassembledName: step.line.code,
        number: step.line.name,
        product: { class: step.line.cls, name: step.line.cls === 1 ? 'Sydney Trains Network' : step.line.cls === 2 ? 'Sydney Metro Network' : 'Sydney Light Rail Network', iconId: step.line.cls },
        destination: { name: `${svc.towards.replace(/ Light Rail$/, '')}` },
      },
      stopSequence: svc.stopTimes.map((st, n) => stopRef(st.name, plat(st.name), {
        ...(n > 0 ? { arrivalTimePlanned: iso(st.planned), arrivalTimeEstimated: iso(st.est) } : {}),
        ...(n < svc.stopTimes.length - 1 ? { departureTimePlanned: iso(st.planned), departureTimeEstimated: iso(st.est) } : {}),
      })),
      infos: ALERTS[step.line.code] || [],
    });
    // Minimum two-minute connection before the next leg.
    t = (svc.cancelled ? last.planned : last.est) + 2 * MIN;
  }
  return { legs };
}

function trip({ from, to, when }) {
  const o = stopsById.get(from); const d = stopsById.get(to);
  if (!o || !d) return Promise.resolve({ version: 'demo', journeys: [], systemMessages: [{ type: 'error', text: 'Unknown stop' }] });
  const journeys = [];
  for (const plan of plans(o.name, d.name).slice(0, 4)) {
    let t = when ?? Date.now();
    for (let n = 0; n < 6; n++) {
      const j = buildJourney(plan, t);
      journeys.push(j);
      const firstTransit = j.legs.find((l) => l.transportation.product.class !== 100);
      t = Date.parse(firstTransit.origin.departureTimePlanned) + MIN;
    }
  }
  return Promise.resolve({ version: 'demo', journeys });
}

module.exports = { demo: true, stopFinder, stopsNear, trip };
