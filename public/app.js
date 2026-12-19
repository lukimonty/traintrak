// Train Tracker client. No framework: plain modules, localStorage for saved trips.
const TZ = 'Australia/Sydney';
const REFRESH_MS = 30_000;
const MODE_META = {
  train: { letter: 'T', label: 'Sydney Trains', colour: '#F6891F' },
  metro: { letter: 'M', label: 'Sydney Metro', colour: '#168388' },
  lightrail: { letter: 'L', label: 'Light Rail', colour: '#EE343F' },
};

const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const store = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem(`tt:${key}`)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(`tt:${key}`, JSON.stringify(value)); } catch { /* storage full or blocked */ } },
};

const state = {
  demo: false,
  saved: store.get('saved', []),
  editing: false,
  from: null,
  to: null,
  current: null, // { from, to, when }
  results: null, // { trips, fetchedAt, live }
  open: new Set(),
  savedData: new Map(), // saved trip id -> { trips, fetchedAt, live }
};

// ---------- formatting ----------
const clockFmt = new Intl.DateTimeFormat('en-AU', { timeZone: TZ, hour: 'numeric', minute: '2-digit' });
const clockSecFmt = new Intl.DateTimeFormat('en-AU', { timeZone: TZ, hour: 'numeric', minute: '2-digit', second: '2-digit' });
const dayFmt = new Intl.DateTimeFormat('en-AU', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short' });
const clock = (ms) => clockFmt.format(ms).replace(/\s?([ap])m/i, '$1m');

function countdown(ms) {
  const mins = Math.round((ms - Date.now()) / 60_000);
  if (mins <= 0) return { text: 'Now', html: 'Now', label: 'departing now' };
  if (mins < 60) return { text: `${mins} min`, html: `${mins}<small>min</small>`, label: `in ${mins} minute${mins === 1 ? '' : 's'}` };
  return { text: clock(ms), html: esc(clock(ms)), label: `at ${clock(ms)}`, isClock: true };
}

function statusText(t) {
  switch (t.status) {
    case 'cancelled': return 'Cancelled';
    case 'late': return `${t.delayMin} min late`;
    case 'early': return `${-t.delayMin} min early`;
    case 'ontime': return t.delayMin === 1 ? '1 min late' : 'On time';
    case 'scheduled': default: return 'Timetable';
  }
}
const statusClass = (t) => (t.status === 'ontime' && t.delayMin === 1 ? 'late' : t.status);
const statusHtml = (t) => `<span class="status status-${statusClass(t)}">${statusText(t)}</span>`;

// Text colour on a coloured badge: white or near-black, whichever reaches 4.5:1.
function luminance(hex) {
  const [r, g, b] = hex.replace('#', '').match(/../g).map((h) => {
    const c = parseInt(h, 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function textOn(hex) {
  const L = luminance(hex);
  const white = 1.05 / (L + 0.05);
  const dark = (L + 0.05) / (luminance('#111111') + 0.05);
  return white >= 4.5 || white >= dark ? '#FFFFFF' : '#111111';
}

function modeIcon(mode) {
  const m = MODE_META[mode];
  if (!m) return '';
  return `<span class="mode-icon" style="background:${m.colour};color:${textOn(m.colour)}" role="img" aria-label="${m.label}">${m.letter}</span>`;
}
function lineBadge(line) {
  return `<span class="badge" style="background:${esc(line.colour)};color:${textOn(line.colour)}">${esc(line.code || '?')}</span>`;
}
const WALK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M13.5 5.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM9.8 8.9 7 23h2.1l1.8-8 2.1 2v6h2v-7.5l-2.1-2 .6-3A7.3 7.3 0 0 0 19 13v-2a5 5 0 0 1-4.3-2.4l-1-1.6a2 2 0 0 0-1.7-1c-.3 0-.5 0-.8.1L6 8.3V13h2V9.6l1.8-.7"/></svg>';
const ALERT_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M1 21h22L12 2 1 21Zm12-3h-2v-2h2v2Zm0-4h-2v-4h2v4Z"/></svg>';

// The line badge (T8, M1, L2) already says the mode; fall back to the mode icon only when there's no line code.
const lineMark = (leg) => (leg.line.code ? lineBadge(leg.line) : modeIcon(leg.line.mode || leg.mode));

function legsRow(trip) {
  const parts = [];
  for (const leg of trip.legs) {
    if (leg.mode === 'walk') {
      if (leg.durationMin > 0) parts.push(`<span class="walk">${WALK_SVG}<span>${leg.durationMin}<span class="sr-only"> minute walk</span></span></span>`);
    } else {
      parts.push(`<span class="legs-row">${lineMark(leg)}</span>`);
    }
  }
  return `<span class="legs-row">${parts.join('<span class="sep" aria-hidden="true">›</span>')}</span>`;
}

const depTime = (t) => t.depEstimated ?? t.depPlanned;
const upcoming = (trips) => (trips || []).filter((t) => depTime(t) > Date.now() - 30_000);

// ---------- network ----------
async function getJSON(url) {
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}

// Fetch a trip; on failure fall back to the last saved copy (marked not live).
async function loadTrip(from, to, when) {
  const cacheKey = `trip:${from}:${to}`;
  const qs = new URLSearchParams({ from, to });
  if (when) qs.set('when', String(when));
  try {
    const data = await getJSON(`/api/trip?${qs}`);
    if (!when) store.set(cacheKey, { trips: data.trips, fetchedAt: data.fetchedAt });
    return { trips: data.trips, fetchedAt: data.fetchedAt, live: true };
  } catch (err) {
    const cached = !when && store.get(cacheKey, null);
    if (cached) return { ...cached, live: false, error: err.message };
    return { trips: [], fetchedAt: null, live: false, error: err.message };
  }
}

// ---------- combobox ----------
function combobox(input, list, onPick) {
  let items = [];
  let active = -1;
  let timer;
  let req = 0;

  const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); active = -1; };
  const render = (message) => {
    if (message) {
      list.innerHTML = `<li class="empty" role="option" aria-disabled="true">${esc(message)}</li>`;
    } else {
      list.innerHTML = items.map((s, i) => `<li role="option" id="${list.id}-${i}" data-i="${i}" aria-selected="${i === active}">
        <span class="legs-row">${s.modes.map(modeIcon).join('')}</span><span>${esc(s.name)}</span>${s.distance != null ? `<span class="meta">${Math.round(s.distance)} m</span>` : ''}</li>`).join('');
    }
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    if (active >= 0) input.setAttribute('aria-activedescendant', `${list.id}-${active}`);
  };
  const pick = (i) => {
    const s = items[i];
    if (!s) return;
    input.value = s.name;
    close();
    onPick(s);
  };
  async function search() {
    const q = input.value.trim();
    if (q.length < 2) return close();
    const id = ++req;
    try {
      const { stops } = await getJSON(`/api/stops?q=${encodeURIComponent(q)}`);
      if (id !== req) return;
      items = stops;
      active = stops.length ? 0 : -1;
      render(stops.length ? null : 'No train, metro or light rail stops match');
    } catch {
      if (id === req) { items = []; render('Station search needs a connection'); }
    }
  }
  input.addEventListener('input', () => {
    onPick(null);
    clearTimeout(timer);
    timer = setTimeout(search, 160);
  });
  input.addEventListener('keydown', (e) => {
    if (list.hidden || !items.length) return;
    if (e.key === 'ArrowDown') { active = (active + 1) % items.length; render(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { active = (active - 1 + items.length) % items.length; render(); e.preventDefault(); }
    else if (e.key === 'Enter') { if (active >= 0) { pick(active); e.preventDefault(); } }
    else if (e.key === 'Escape') close();
  });
  input.addEventListener('blur', () => setTimeout(close, 150));
  input.addEventListener('focus', () => { if (!input.value) return; input.select(); });
  list.addEventListener('pointerdown', (e) => e.preventDefault()); // keep focus in the input
  list.addEventListener('click', (e) => {
    const li = e.target.closest('li[data-i]');
    if (li) pick(Number(li.dataset.i));
  });
  return { showItems(stops) { items = stops; active = 0; render(); input.focus(); }, close };
}

// ---------- home: search form ----------
const fromInput = $('#from-input');
const toInput = $('#to-input');
const whenInput = $('#when-input');

function setStop(which, stop) {
  state[which] = stop;
  const input = which === 'from' ? fromInput : toInput;
  if (stop) input.value = stop.name;
}

combobox(fromInput, $('#from-list'), (s) => {
  state.from = s;
  $('#nearest-note').textContent = '';
  if (s) (state.to ? submitSearch() : toInput.focus());
});
combobox(toInput, $('#to-list'), (s) => {
  state.to = s;
  if (s && state.from) submitSearch(); // one less tap: picking the destination searches
});

$('#swap-btn').addEventListener('click', () => {
  const { from, to } = state;
  const fv = fromInput.value;
  fromInput.value = toInput.value;
  toInput.value = fv;
  state.from = to;
  state.to = from;
});

for (const radio of document.querySelectorAll('input[name="when"]')) {
  radio.addEventListener('change', () => {
    const later = radio.value === 'later' && radio.checked;
    whenInput.hidden = !later;
    if (later && !whenInput.value) {
      const d = new Date(Date.now() + 30 * 60_000);
      d.setSeconds(0, 0);
      whenInput.value = new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
    }
    if (later) whenInput.focus();
  });
}

function chosenWhen() {
  const later = $('input[name="when"][value="later"]').checked;
  if (!later || !whenInput.value) return null;
  const t = new Date(whenInput.value).getTime();
  return Number.isFinite(t) ? t : null;
}

$('#search-form').addEventListener('submit', (e) => { e.preventDefault(); submitSearch(); });

function submitSearch() {
  const err = $('#search-error');
  err.textContent = '';
  if (!state.from) { err.textContent = 'Choose a station to leave from.'; fromInput.focus(); return; }
  if (!state.to) { err.textContent = 'Choose where you are going.'; toInput.focus(); return; }
  if (state.from.id === state.to.id) { err.textContent = 'Origin and destination are the same.'; return; }
  const fromSheet = history.state?.sheet;
  closeSheet({ silent: true });
  openTrip(state.from, state.to, chosenWhen(), { replace: fromSheet });
}

// Nearest station: on tap, and as the default origin when location is already allowed.
async function useNearest({ quiet = false } = {}) {
  const note = $('#nearest-note');
  if (!('geolocation' in navigator)) { if (!quiet) note.textContent = 'Location is not available on this device.'; return; }
  if (!quiet) note.textContent = 'Finding the nearest station…';
  navigator.geolocation.getCurrentPosition(async (pos) => {
    try {
      const { stops } = await getJSON(`/api/nearby?lat=${pos.coords.latitude}&lon=${pos.coords.longitude}`);
      if (!stops.length) { if (!quiet) note.textContent = 'No stations found nearby.'; return; }
      if (quiet && state.from) return; // the user already chose
      setStop('from', stops[0]);
      note.textContent = `Nearest: ${stops[0].name}${stops[0].distance != null ? ` (${formatDistance(stops[0].distance)})` : ''}`;
    } catch (err) {
      if (!quiet) note.textContent = err.message;
    }
  }, (err) => {
    if (!quiet) note.textContent = err.code === 1 ? 'Location permission was declined.' : 'Could not get your location.';
  }, { enableHighAccuracy: false, timeout: 10_000, maximumAge: 60_000 });
}
const formatDistance = (m) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`);
$('#nearest-btn').addEventListener('click', () => useNearest());

// ---------- home: saved trips ----------
const saveSaved = () => store.set('saved', state.saved);
const tripKey = (from, to) => `${from}>${to}`;
const findSaved = (from, to) => state.saved.find((s) => s.from.id === from && s.to.id === to);

function renderSaved() {
  const list = $('#saved-list');
  const edit = $('#edit-saved');
  const empty = state.saved.length === 0;
  $('#saved-empty').hidden = !empty;
  list.hidden = empty;
  $('#saved-updated').hidden = empty;
  renderSavedAlerts();
  edit.hidden = empty;
  if (empty) state.editing = false;
  edit.textContent = state.editing ? 'Done' : 'Edit';
  edit.setAttribute('aria-pressed', String(state.editing));

  list.innerHTML = state.saved.map((s, i) => {
    const data = state.savedData.get(s.id);
    const trips = upcoming(data?.trips);
    // The big time is the next service that is actually running; earlier cancellations are noted.
    const next = trips.find((t) => t.status !== 'cancelled');
    const cancelledFirst = trips.filter((t) => t.status === 'cancelled' && depTime(t) < (next ? depTime(next) : Infinity));
    const firstTransit = next?.legs.find((l) => l.mode !== 'walk');
    const stripe = firstTransit?.line.colour || 'var(--border)';
    let body;
    if (!data) body = '<span class="skeleton" aria-label="Loading"></span>';
    else if (!next) body = `<span class="meta">${data.error ? esc(data.error) : 'No upcoming services found'}</span>`;
    else {
      const cd = countdown(depTime(next));
      const later = trips.filter((t) => t !== next && t.status !== 'cancelled' && depTime(t) > depTime(next)).slice(0, 2).map((t) => clock(depTime(t))).join(', ');
      body = `<span class="big-time" aria-label="Next departure ${cd.label}">${cd.html}</span>
        <span class="clock">${clock(depTime(next))}</span>
        ${statusHtml(next)}
        ${next.platform ? `<span class="plat">Platform ${esc(next.platform)}</span>` : ''}
        ${legsRow(next)}
        ${later ? `<span class="clock">Then ${later}</span>` : ''}
        ${cancelledFirst.length ? `<span class="status status-cancelled">${cancelledFirst.map((t) => clock(t.depPlanned)).join(', ')} cancelled</span>` : ''}`;
    }
    const editBtns = state.editing ? `<div class="saved-edit">
        <button class="icon-btn" type="button" data-act="up" data-i="${i}" aria-label="Move ${esc(s.name)} up" ${i === 0 ? 'disabled' : ''}><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="m12 8-6 6 1.4 1.4 4.6-4.6 4.6 4.6L18 14z"/></svg></button>
        <button class="icon-btn" type="button" data-act="down" data-i="${i}" aria-label="Move ${esc(s.name)} down" ${i === state.saved.length - 1 ? 'disabled' : ''}><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="m12 16 6-6-1.4-1.4-4.6 4.6-4.6-4.6L6 10z"/></svg></button>
        <button class="icon-btn" type="button" data-act="rename" data-i="${i}" aria-label="Rename ${esc(s.name)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3 17.2V21h3.8L17.8 10l-3.8-3.8L3 17.2ZM20.7 7a1 1 0 0 0 0-1.4l-2.3-2.3a1 1 0 0 0-1.4 0l-1.8 1.8 3.7 3.7L20.7 7Z"/></svg></button>
        <button class="icon-btn" type="button" data-act="delete" data-i="${i}" aria-label="Delete ${esc(s.name)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6v12ZM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4Z"/></svg></button>
      </div>` : '';
    return `<li class="card saved-card">
      <span class="saved-stripe" style="background:${esc(stripe)}" aria-hidden="true"></span>
      <button class="saved-main" type="button" data-act="open" data-i="${i}">
        <span class="saved-head"><span class="saved-name">${esc(s.name)}</span></span>
        <span class="saved-route">${esc(s.from.name)} → ${esc(s.to.name)}</span>
        <span class="saved-next">${body}</span>
      </button>
      ${editBtns}
    </li>`;
  }).join('');

  const times = [...state.savedData.values()].filter((d) => d.fetchedAt);
  const anyStale = [...state.savedData.values()].some((d) => !d.live);
  const newest = times.length ? Math.max(...times.map((d) => d.fetchedAt)) : null;
  $('#saved-updated').textContent = newest
    ? `${anyStale ? 'Not live: saved copy from' : 'Updated'} ${clockSecFmt.format(newest)}${state.demo ? ' · demo data' : ''}`
    : '';
}

// Warnings for the saved trips, listed once under them, each collapsed to its title.
function renderSavedAlerts() {
  const byId = new Map();
  for (const s of state.saved) {
    for (const t of upcoming(state.savedData.get(s.id)?.trips)) {
      for (const a of t.alerts) {
        const k = a.id || a.title;
        if (!byId.has(k)) byId.set(k, { ...a, trips: new Set() });
        byId.get(k).trips.add(s.name);
      }
    }
  }
  const alerts = [...byId.values()];
  const box = $('#saved-alerts');
  const openKeys = new Set([...box.querySelectorAll('details[open]')].map((d) => d.dataset.key));
  box.innerHTML = alerts.length ? `<h2 class="section-title">Service alerts</h2><div class="alerts">${alerts.map((a) => {
    const key = a.id || a.title;
    return `<details class="alert" data-key="${esc(key)}"${openKeys.has(key) ? ' open' : ''}>
      <summary>${ALERT_SVG}<span class="alert-text"><span>${esc(a.title)}</span><span class="alert-trips">${esc([...a.trips].join(', '))}</span></span></summary>
      ${a.body ? `<p>${esc(a.body)}</p>` : ''}${a.url ? `<p><a href="${esc(a.url)}" target="_blank" rel="noopener">More information</a></p>` : ''}
    </details>`;
  }).join('')}</div>` : '';
}

$('#saved-list').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const i = Number(btn.dataset.i);
  const s = state.saved[i];
  switch (btn.dataset.act) {
    case 'open': openTrip(s.from, s.to, null); break;
    case 'up': if (i > 0) { [state.saved[i - 1], state.saved[i]] = [state.saved[i], state.saved[i - 1]]; saveSaved(); renderSaved(); focusAct('up', i - 1); } break;
    case 'down': if (i < state.saved.length - 1) { [state.saved[i + 1], state.saved[i]] = [state.saved[i], state.saved[i + 1]]; saveSaved(); renderSaved(); focusAct('down', i + 1); } break;
    case 'rename': renameSaved(i); break;
    case 'delete': {
      const [removed] = state.saved.splice(i, 1);
      saveSaved();
      renderSaved();
      toast(`Deleted “${removed.name}”`, 'Undo', () => { state.saved.splice(i, 0, removed); saveSaved(); renderSaved(); refreshSaved(); });
      break;
    }
  }
});
function focusAct(act, i) {
  const el = $(`#saved-list button[data-act="${act}"][data-i="${i}"]`);
  (el && !el.disabled ? el : $(`#saved-list button[data-act="open"][data-i="${i}"]`))?.focus();
}

$('#edit-saved').addEventListener('click', () => { state.editing = !state.editing; renderSaved(); });

function renameSaved(i) {
  const dlg = $('#rename-dialog');
  const input = $('#rename-input');
  input.value = state.saved[i].name;
  dlg.returnValue = '';
  dlg.showModal();
  input.select();
  dlg.addEventListener('close', () => {
    const name = input.value.trim();
    if (dlg.returnValue === 'save' && name) { state.saved[i].name = name; saveSaved(); renderSaved(); }
  }, { once: true });
}

async function refreshSaved() {
  await Promise.all(state.saved.map(async (s) => {
    const data = await loadTrip(s.from.id, s.to.id, null);
    state.savedData.set(s.id, data);
  }));
  renderSaved();
  updateOfflineBanner();
}

// ---------- results ----------
function openTrip(from, to, when, { push = true, replace = false } = {}) {
  state.current = { from, to, when };
  state.results = null;
  state.open.clear();
  if (push) {
    const qs = new URLSearchParams({ from: from.id, fromName: from.name, to: to.id, toName: to.name });
    if (when) qs.set('when', String(when));
    history[replace ? 'replaceState' : 'pushState']({ view: 'results' }, '', `#/trip?${qs}`);
  }
  showView('results');
  renderResults();
  refreshResults();
  window.scrollTo(0, 0);
}

async function refreshResults() {
  const cur = state.current;
  if (!cur) return;
  $('#results-list').setAttribute('aria-busy', 'true');
  const data = await loadTrip(cur.from.id, cur.to.id, cur.when);
  if (state.current !== cur) return;
  state.results = data;
  $('#results-list').setAttribute('aria-busy', 'false');
  renderResults();
  updateOfflineBanner();
}

function renderResults() {
  const cur = state.current;
  if (!cur) return;
  const view = $('#view-results') || document;
  const openKeys = new Set([...view.querySelectorAll('details[data-key][open]')].map((d) => d.dataset.key));
  drawResults(cur);
  for (const d of view.querySelectorAll('details[data-key]')) if (openKeys.has(d.dataset.key)) d.open = true;
}

function drawResults(cur) {
  $('#results-title').innerHTML = `<span>${esc(cur.from.name)}</span><span class="arrow">to ${esc(cur.to.name)}</span>`;
  document.title = `${cur.from.name} to ${cur.to.name} · Train Tracker`;
  const saved = findSaved(cur.from.id, cur.to.id);
  const saveBtn = $('#save-btn');
  saveBtn.setAttribute('aria-pressed', String(Boolean(saved)));
  saveBtn.setAttribute('aria-label', saved ? `Saved as ${saved.name}. Tap to remove` : 'Save trip');
  $('#results-when').textContent = cur.when ? `Leaving after ${dayFmt.format(cur.when)}, ${clock(cur.when)}` : '';

  const list = $('#results-list');
  const r = state.results;
  if (!r) {
    list.innerHTML = Array.from({ length: 3 }, () => '<li class="card dep"><div class="dep-btn"><span class="skeleton"></span></div></li>').join('');
    $('#results-alerts').innerHTML = '';
    $('#results-updated').textContent = 'Loading live times…';
    return;
  }
  const trips = cur.when ? r.trips : upcoming(r.trips);

  // Alerts across all results, shown once at the top.
  const seen = new Set();
  const alerts = trips.flatMap((t) => t.alerts).filter((a) => !seen.has(a.id) && seen.add(a.id));
  $('#results-alerts').innerHTML = alerts.length ? `<details class="alert-group" data-key="all-alerts">
      <summary>${ALERT_SVG}<span>${alertCount(alerts.length)}</span><svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="m12 16 6-6-1.4-1.4-4.6 4.6-4.6-4.6L6 10z"/></svg></summary>
      <div class="alerts">${alerts.map((a) => `<details class="alert" data-key="all-${esc(a.id)}">
      <summary>${ALERT_SVG}<span>${esc(a.title)}</span></summary>
      ${a.body ? `<p>${esc(a.body)}</p>` : ''}${a.url ? `<p><a href="${esc(a.url)}" target="_blank" rel="noopener">More information</a></p>` : ''}
    </details>`).join('')}</div></details>` : '';

  if (!trips.length) {
    list.innerHTML = `<li class="card empty-state">${r.error ? `${esc(r.error)}. Tap Refresh to try again.` : 'No train, metro or light rail services found for this trip.'}</li>`;
  } else {
    list.innerHTML = trips.map((t, i) => {
      const cd = countdown(depTime(t));
      const open = state.open.has(t.id);
      const first = t.legs.find((l) => l.mode !== 'walk');
      const changes = t.changes === 0 ? 'Direct' : `${t.changes} change${t.changes > 1 ? 's' : ''}`;
      const delayed = t.depEstimated != null && t.depEstimated !== t.depPlanned;
      return `<li class="card dep${t.status === 'cancelled' ? ' is-cancelled' : ''}" data-open="${open}">
        <button class="dep-btn" type="button" data-id="${esc(t.id)}" aria-expanded="${open}" aria-controls="dep-${i}">
          <span class="dep-when">
            <span class="big-time" aria-label="${cd.label}">${cd.html}</span>
            ${delayed ? `<span class="clock"><s aria-label="scheduled ${clock(t.depPlanned)}">${clock(t.depPlanned)}</s> ${clock(t.depEstimated)}</span>`
              : cd.isClock ? '' : `<span class="clock">${clock(depTime(t))}</span>`}
          </span>
          <span class="dep-info">
            ${legsRow(t)}
            <span class="dep-sub">${first?.towards ? `<span>to ${esc(first.towards)}</span>` : ''}<span>${changes}</span><span>${t.durationMin} min</span><span>arr ${clock(t.arrive)}</span></span>
          </span>
          <span class="dep-right">
            ${t.platform ? `<span class="plat">Plat ${esc(t.platform)}</span>` : ''}
            ${statusHtml(t)}
          </span>
          <span class="dep-icons">
            ${t.alerts.length ? `<span class="alert-line" style="margin:0">${ALERT_SVG}<span class="sr-only">Has service alerts</span></span>` : ''}
            <svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="m12 16 6-6-1.4-1.4-4.6 4.6-4.6-4.6L6 10z"/></svg>
          </span>
        </button>
        <div class="dep-detail" id="dep-${i}" ${open ? '' : 'hidden'}>${open ? legsDetail(t) : ''}</div>
      </li>`;
    }).join('');
  }

  const updated = r.fetchedAt ? clockSecFmt.format(r.fetchedAt) : null;
  $('#results-updated').textContent = r.live
    ? `Updated ${updated}${cur.when ? '' : ' · refreshes every 30 s'}${state.demo ? ' · demo data' : ''}`
    : updated ? `Not live: saved copy from ${updated}` : (r.error || 'Live data unavailable');
}

const alertCount = (n) => `${n} service alert${n === 1 ? '' : 's'}`;

function legStop(time, name, platform) {
  return `<div class="leg-stop"><b class="leg-time">${clock(time)}</b><span class="leg-name">${esc(name)}</span>${platform ? `<span class="plat-pill">Plat ${esc(platform)}</span>` : ''}</div>`;
}

function legAlerts(t, li, alerts) {
  const seen = new Set();
  const list = alerts.filter((a) => { const k = a.id || a.title; return !seen.has(k) && seen.add(k); });
  if (!list.length) return '';
  return `<details class="leg-alerts" data-key="${esc(`${t.id}-${li}-alerts`)}">
    <summary>${ALERT_SVG}<span>${alertCount(list.length)}</span></summary>
    <ul>${list.map((a) => `<li>${esc(a.title)}</li>`).join('')}</ul></details>`;
}

function legsDetail(t) {
  return t.legs.map((leg, li) => {
    if (leg.mode === 'walk') {
      return `<div class="leg leg-walk"><span class="leg-stripe"></span><div><div class="leg-head walk">${WALK_SVG}<span>Walk ${leg.durationMin} min to ${esc(leg.to)}</span></div></div></div>`;
    }
    const dep = leg.depEstimated ?? leg.depPlanned;
    const arr = leg.arrEstimated ?? leg.arrPlanned;
    const middle = leg.stops.slice(1, -1);
    return `<div class="leg"><span class="leg-stripe" style="background:${esc(leg.line.colour)}"></span><div>
      <div class="leg-head">${lineMark(leg)}<span>${esc(leg.towards ? `to ${leg.towards}` : leg.lineName)}</span>${leg.cancelled ? '<span class="status status-cancelled">Cancelled</span>' : ''}</div>
      <div class="leg-times">
        ${legStop(dep, leg.from, leg.platform)}
        ${legStop(arr, leg.to, leg.arrivalPlatform)}
      </div>
      ${middle.length ? `<details class="stops-toggle" data-key="${esc(`${t.id}-${li}-stops`)}"><summary>${middle.length} stop${middle.length > 1 ? 's' : ''} in between</summary>
        <ol class="stops">${leg.stops.map((s) => `<li><span>${esc(s.name)}</span>${s.time ? `<time>${clock(s.time)}</time>` : ''}</li>`).join('')}</ol></details>` : '<p class="meta">Non-stop</p>'}
      ${legAlerts(t, li, leg.alerts)}
    </div></div>`;
  }).join('');
}

$('#results-list').addEventListener('click', (e) => {
  const btn = e.target.closest('.dep-btn[data-id]');
  if (!btn) return;
  const id = btn.dataset.id;
  if (state.open.has(id)) state.open.delete(id); else state.open.add(id);
  renderResults();
  $(`.dep-btn[data-id="${CSS.escape(id)}"]`)?.focus();
});

$('#back-btn').addEventListener('click', () => {
  if (history.state?.view === 'results') history.back();
  else { history.replaceState(null, '', '#/'); showView('home'); }
});
$('#reverse-btn').addEventListener('click', () => {
  const { from, to, when } = state.current;
  openTrip(to, from, when, { push: false });
  const qs = new URLSearchParams({ from: to.id, fromName: to.name, to: from.id, toName: from.name });
  if (when) qs.set('when', String(when));
  history.replaceState({ view: 'results' }, '', `#/trip?${qs}`);
});
$('#refresh-btn').addEventListener('click', () => refreshResults());

$('#save-btn').addEventListener('click', () => {
  const { from, to } = state.current;
  const existing = findSaved(from.id, to.id);
  if (existing) {
    const i = state.saved.indexOf(existing);
    state.saved.splice(i, 1);
    saveSaved();
    renderResults();
    toast(`Removed “${existing.name}”`, 'Undo', () => { state.saved.splice(i, 0, existing); saveSaved(); renderResults(); });
    return;
  }
  const dlg = $('#save-dialog');
  const input = $('#save-name');
  input.value = to.name;
  dlg.returnValue = '';
  dlg.showModal();
  input.select();
  dlg.addEventListener('close', () => {
    const name = input.value.trim();
    if (dlg.returnValue !== 'save' || !name) return;
    const entry = { id: tripKey(from.id, to.id), name, from: { id: from.id, name: from.name, modes: from.modes || [] }, to: { id: to.id, name: to.name, modes: to.modes || [] } };
    state.saved.push(entry);
    saveSaved();
    if (state.results?.live) state.savedData.set(entry.id, state.results);
    renderResults();
    toast(`Saved as “${name}”. It's on your home screen.`);
  }, { once: true });
});
$('#name-chips').addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  $('#save-name').value = chip.textContent;
  $('#save-confirm').focus();
});

// ---------- backup / import ----------
const b64url = {
  enc: (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
  dec: (s) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))),
};
$('#backup-btn').addEventListener('click', () => {
  const dlg = $('#backup-dialog');
  const payload = state.saved.map((s) => ({ n: s.name, f: [s.from.id, s.from.name, s.from.modes], t: [s.to.id, s.to.name, s.to.modes] }));
  $('#backup-link').value = state.saved.length ? `${location.origin}/#import=${b64url.enc(JSON.stringify(payload))}` : '';
  $('#backup-status').textContent = state.saved.length ? '' : 'You have no saved trips yet.';
  $('#backup-copy').disabled = !state.saved.length;
  dlg.showModal();
});
$('#backup-copy').addEventListener('click', async () => {
  const link = $('#backup-link').value;
  try {
    if (navigator.share && matchMedia('(pointer: coarse)').matches) await navigator.share({ title: 'Train Tracker saved trips', url: link });
    else { await navigator.clipboard.writeText(link); $('#backup-status').textContent = 'Link copied.'; }
  } catch {
    $('#backup-link').select();
    $('#backup-status').textContent = 'Select the link and copy it.';
  }
});

function importFromHash() {
  const m = location.hash.match(/^#import=([\w-]+)$/);
  if (!m) return false;
  history.replaceState(null, '', '#/');
  try {
    const items = JSON.parse(b64url.dec(m[1]));
    const incoming = items.map((x) => ({
      id: tripKey(String(x.f[0]), String(x.t[0])), name: String(x.n).slice(0, 30),
      from: { id: String(x.f[0]), name: String(x.f[1]), modes: x.f[2] || [] },
      to: { id: String(x.t[0]), name: String(x.t[1]), modes: x.t[2] || [] },
    })).filter((s) => !state.saved.some((e) => e.id === s.id));
    if (!incoming.length) { toast('Those trips are already saved.'); return true; }
    if (confirm(`Add ${incoming.length} saved trip${incoming.length > 1 ? 's' : ''} to this device?`)) {
      state.saved.push(...incoming);
      saveSaved();
      toast(`Added ${incoming.length} trip${incoming.length > 1 ? 's' : ''}.`);
    }
  } catch {
    toast('That backup link is damaged.');
  }
  return true;
}

// ---------- toast ----------
let toastTimer;
function toast(message, actionLabel, action) {
  const el = $('#toast');
  el.innerHTML = `<span>${esc(message)}</span>${actionLabel ? `<button class="btn-text" type="button">${esc(actionLabel)}</button>` : ''}`;
  el.hidden = false;
  if (actionLabel) el.querySelector('button').addEventListener('click', () => { el.hidden = true; action(); }, { once: true });
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, actionLabel ? 6000 : 3500);
}

// ---------- views, routing, refresh loop ----------
function showView(name) {
  $('#view-home').hidden = name !== 'home';
  $('#view-results').hidden = name !== 'results';
  $('#new-trip-btn').hidden = name !== 'home';
  if (name === 'home') {
    document.title = 'Train Tracker';
    state.current = null;
    renderSaved();
    refreshSaved();
  }
}

// ---------- new trip sheet ----------
// Opens over Home. It adds a history entry so the phone's back gesture closes it.
const sheet = $('#search-sheet');
function openSheet() {
  if (sheet.open) return;
  history.pushState({ sheet: true }, '', '#/new');
  sheet.showModal();
  if (!state.from) fromInput.focus(); else toInput.focus();
}
function closeSheet({ silent = false } = {}) {
  if (!sheet.open) return;
  sheet.close();
  if (!silent && history.state?.sheet) history.back();
}
$('#new-trip-btn').addEventListener('click', openSheet);
$('#sheet-close').addEventListener('click', () => closeSheet());
sheet.addEventListener('cancel', (e) => { e.preventDefault(); closeSheet(); });
sheet.addEventListener('click', (e) => { if (e.target === sheet) closeSheet(); });

function route() {
  if (importFromHash()) { showView('home'); return; }
  if (sheet.open && !history.state?.sheet) sheet.close();
  if (location.hash === '#/new') {
    // Reloaded or came forward onto the sheet: show Home with the sheet open.
    showView('home');
    if (!sheet.open) { history.replaceState({ sheet: true }, '', '#/new'); sheet.showModal(); }
    return;
  }
  const m = location.hash.match(/^#\/trip\?(.*)$/);
  if (m) {
    const p = new URLSearchParams(m[1]);
    const from = { id: p.get('from'), name: p.get('fromName') || p.get('from'), modes: [] };
    const to = { id: p.get('to'), name: p.get('toName') || p.get('to'), modes: [] };
    if (from.id && to.id) { openTrip(from, to, p.get('when') ? Number(p.get('when')) : null, { push: false }); return; }
  }
  showView('home');
}
window.addEventListener('popstate', route);

function updateOfflineBanner() {
  const stale = state.current ? state.results && !state.results.live : [...state.savedData.values()].some((d) => !d.live);
  $('#offline-banner').hidden = navigator.onLine && !stale;
  $('#offline-banner').textContent = navigator.onLine
    ? 'Live times are unavailable right now. Showing saved copies, which are not live.'
    : "You're offline. Times shown are saved copies and not live.";
}
window.addEventListener('online', () => { updateOfflineBanner(); tick(true); });
window.addEventListener('offline', updateOfflineBanner);

// Refresh live data every 30 s while visible; redraw countdowns every 15 s.
let lastFetch = Date.now();
function tick(force = false) {
  if (document.hidden) return;
  const due = force || Date.now() - lastFetch >= REFRESH_MS;
  if (state.current) {
    if (due && !state.current.when) { lastFetch = Date.now(); refreshResults(); } else renderResults();
  } else if (!$('#view-home').hidden) {
    if (due) { lastFetch = Date.now(); refreshSaved(); } else renderSaved();
  }
}
setInterval(tick, 15_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(Date.now() - lastFetch >= REFRESH_MS); });

// ---------- start ----------
(async function start() {
  try {
    const cfg = await getJSON('/api/config');
    state.demo = cfg.demo;
    $('#demo-banner').hidden = !cfg.demo;
  } catch { /* offline: carry on with cached data */ }
  route();
  try {
    const perm = await navigator.permissions?.query({ name: 'geolocation' });
    if (perm?.state === 'granted' && !state.from) useNearest({ quiet: true });
  } catch { /* permissions API unsupported */ }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
})();
