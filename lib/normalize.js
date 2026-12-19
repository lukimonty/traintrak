// Turns Trip Planner rapidJSON into the small shapes the app uses.
const lines = require('../config/lines.json');

const CLASS_TO_MODE = { 1: 'train', 2: 'metro', 4: 'lightrail' };
const WALK_CLASSES = new Set([99, 100]);
const RAIL_CLASSES = new Set([1, 2, 4]);

function modeOf(cls) {
  if (WALK_CLASSES.has(cls)) return 'walk';
  return CLASS_TO_MODE[cls] || 'other';
}

function stationName(loc) {
  if (!loc) return '';
  // Prefer the location's own name. Its parent is the station for a platform, but the
  // suburb for a stop ("Central Station" has parent "Sydney"), so never use a suburb.
  // Live data can also put the platform in a name ("Beverly Hills Station, Platform 1"),
  // so strip each one and skip any that are only a platform label.
  const parent = loc.parent && !/^(?:locality|suburb)$/i.test(loc.parent.type || '') ? loc.parent : {};
  const names = [loc.disassembledName, loc.name, parent.disassembledName, parent.name]
    .filter(Boolean).map(stripSuburb).filter((n) => n && !/^(?:Platform|Plat\.?|Stand|Wharf)\b/i.test(n));
  return names[0] || '';
}

function stripSuburb(name) {
  // "Parramatta Station, Parramatta" -> "Parramatta Station"; "Central Station, Platform 16" -> "Central Station"
  return name.split(',')[0].trim();
}

function platformOf(loc) {
  if (!loc) return null;
  const text = [loc.disassembledName, loc.name, loc.properties?.platformName, loc.properties?.platform].filter(Boolean).join(' ');
  const m = text.match(/\b(?:Platform|Plat\.?)\s*([A-Z0-9]+)/i);
  return m ? m[1] : null;
}

function classesOf(loc) {
  if (Array.isArray(loc.productClasses)) return loc.productClasses.map(Number);
  if (Array.isArray(loc.modes)) return loc.modes.map(Number);
  const list = loc.properties?.STOP_MEANS_LIST || loc.properties?.STOP_MAJOR_MEANS;
  if (list) return String(list).split(',').map(Number);
  return null;
}

function toStop(loc) {
  const classes = classesOf(loc) || [];
  const name = stationName(loc).replace(/\s+Station$/, '');
  return {
    id: String(loc.parent?.type === 'stop' && loc.type === 'platform' ? loc.parent.id : loc.id),
    name,
    modes: classes.filter((c) => RAIL_CLASSES.has(c)).map((c) => CLASS_TO_MODE[c]),
  };
}

// stop_finder -> [{ id, name, modes }]
function stops(raw) {
  const seen = new Set();
  return (raw.locations || [])
    .filter((l) => l.type === 'stop' || l.type === 'platform')
    .sort((a, b) => (b.isBest ? 1 : 0) - (a.isBest ? 1 : 0) || (b.matchQuality || 0) - (a.matchQuality || 0))
    .map(toStop)
    .filter((s) => s.modes.length && !seen.has(s.id) && seen.add(s.id))
    .slice(0, 8);
}

// coord -> nearest rail stops with distance in metres
function nearby(raw) {
  const out = [];
  const seen = new Set();
  for (const loc of raw.locations || []) {
    const classes = classesOf(loc);
    const isRail = classes ? classes.some((c) => RAIL_CLASSES.has(c)) : /station|light rail|metro/i.test(loc.name || '');
    if (!isRail) continue;
    const s = toStop(loc);
    if (!s.modes.length && classes === null) s.modes = ['train'];
    if (seen.has(s.id)) continue;
    seen.add(s.id);
    out.push({ ...s, distance: loc.properties?.distance != null ? Number(loc.properties.distance) : null });
  }
  return out.sort((a, b) => (a.distance ?? 1e9) - (b.distance ?? 1e9)).slice(0, 5);
}

function stripHtml(html = '') {
  return String(html).replace(/<br\s*\/?>(\s*)/gi, '\n').replace(/<\/p>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, '\n\n').trim();
}

function lineCode(t) {
  const candidates = [t?.disassembledName, t?.number, t?.name].filter(Boolean);
  for (const c of candidates) {
    const m = String(c).match(/\b([TML]\d{1,2})\b/);
    if (m) return m[1];
  }
  return t?.disassembledName || '';
}

function lineInfo(code, mode) {
  const l = lines.lines[code];
  const colour = l?.colour || lines.modes[mode]?.colour || '#6F818E';
  return { code, colour, mode: l?.mode || mode };
}

const ms = (s) => (s ? Date.parse(s) : null);

function leg(raw) {
  const cls = raw.transportation?.product?.class;
  const mode = modeOf(cls);
  const dep = ms(raw.origin?.departureTimeEstimated) ?? ms(raw.origin?.departureTimePlanned);
  const arr = ms(raw.destination?.arrivalTimeEstimated) ?? ms(raw.destination?.arrivalTimePlanned);
  const base = {
    mode,
    from: stationName(raw.origin).replace(/\s+Station$/, ''),
    to: stationName(raw.destination).replace(/\s+Station$/, ''),
    depPlanned: ms(raw.origin?.departureTimePlanned),
    depEstimated: raw.isRealtimeControlled ? ms(raw.origin?.departureTimeEstimated) : null,
    arrPlanned: ms(raw.destination?.arrivalTimePlanned),
    arrEstimated: raw.isRealtimeControlled ? ms(raw.destination?.arrivalTimeEstimated) : null,
    durationMin: Math.round((raw.duration ?? ((arr - dep) / 1000)) / 60),
  };
  if (mode === 'walk') return base;
  const code = lineCode(raw.transportation);
  const statuses = [].concat(raw.realtimeStatus || []);
  return {
    ...base,
    line: lineInfo(code, mode),
    lineName: raw.transportation?.number || raw.transportation?.name || code,
    towards: raw.transportation?.destination?.name || '',
    platform: platformOf(raw.origin),
    arrivalPlatform: platformOf(raw.destination),
    realtime: Boolean(raw.isRealtimeControlled),
    cancelled: statuses.some((s) => /CANCEL/i.test(s)) || raw.isCancelled === true,
    stops: (raw.stopSequence || []).map((s) => ({
      name: stationName(s).replace(/\s+Station$/, ''),
      time: ms(s.departureTimeEstimated || s.arrivalTimeEstimated || s.departureTimePlanned || s.arrivalTimePlanned),
    })),
    alerts: (raw.infos || []).map((i) => ({
      id: String(i.id || i.subtitle || i.title || ''),
      title: stripHtml(i.subtitle || i.title || 'Service alert'),
      body: stripHtml(i.content || ''),
      url: i.url || null,
      priority: i.priority || 'normal',
    })),
  };
}

function delayMinutes(planned, estimated) {
  if (planned == null || estimated == null) return null;
  return Math.round((estimated - planned) / 60_000);
}

// trip -> next departures (sorted, de-duplicated, max 5)
function trips(raw, { now = Date.now(), limit = 5 } = {}) {
  const seen = new Map();
  for (const j of raw.journeys || []) {
    const legs = (j.legs || []).map(leg);
    const transit = legs.filter((l) => l.mode !== 'walk');
    if (!transit.length) continue;
    const first = transit[0];
    const lastLeg = legs.at(-1);
    const depart = first.depEstimated ?? first.depPlanned;
    const arrive = lastLeg.arrEstimated ?? lastLeg.arrPlanned;
    if (depart < now - 60_000 && !first.cancelled) continue; // already left
    // One option per first service: keep the fastest way to continue from it.
    const key = `${first.line.code}@${first.depPlanned}`;
    const prev = seen.get(key);
    if (prev && prev.arrive <= arrive) continue;
    const alerts = [];
    const alertIds = new Set();
    for (const l of transit) for (const a of l.alerts) if (!alertIds.has(a.id)) { alertIds.add(a.id); alerts.push(a); }
    const delay = delayMinutes(first.depPlanned, first.depEstimated);
    seen.set(key, {
      id: key,
      depPlanned: first.depPlanned,
      depEstimated: first.depEstimated,
      delayMin: delay,
      status: first.cancelled ? 'cancelled' : delay == null ? 'scheduled' : delay >= 2 ? 'late' : delay <= -1 ? 'early' : 'ontime',
      arrive,
      durationMin: Math.round((arrive - depart) / 60_000),
      changes: Math.max(0, transit.length - 1),
      platform: first.platform,
      modes: [...new Set(transit.map((l) => l.mode))],
      legs,
      alerts,
    });
  }
  return [...seen.values()].sort((a, b) => (a.depEstimated ?? a.depPlanned) - (b.depEstimated ?? b.depPlanned)).slice(0, limit);
}

module.exports = { stops, nearby, trips, stripHtml, lineCode, platformOf };
