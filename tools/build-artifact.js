// Builds dist/demo.html: a single-file, demo-only copy of the app that runs with no server
// (the demo network and normaliser run in the page). Used for the shareable Claude artifact.
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

let html = read('public/index.html');
let css = read('public/styles.css');
let app = read('public/app.js');

// Theme: follow the viewer's data-theme when it is set, else the system setting.
const dark = css.match(/@media \(prefers-color-scheme: dark\) \{\n  :root \{([\s\S]*?)\n  \}\n\}/);
if (!dark) throw new Error('dark theme block not found');
css = css.replace(dark[0], `@media (prefers-color-scheme: dark) {\n  :root:not([data-theme=light]) {${dark[1]}\n  }\n}\n:root[data-theme=dark] {${dark[1]}\n  color-scheme: dark;\n}\n:root[data-theme=light] { color-scheme: light; }`);
// The sandbox has no location access or service worker, and backup links point at a server.
css += '\n#nearest-btn, #backup-btn { display: none !important; }\n';

// Browser-side stand-in for the server's /api routes, using the same demo + normaliser code.
const mod = (src) => `function (module, exports, require) {\n${src}\n}`;
const shim = `
(() => {
  const sources = {
    'lines': ${mod('module.exports = ' + read('config/lines.json'))},
    'normalize': ${mod(read('lib/normalize.js'))},
    'demo': ${mod(read('lib/demo.js'))},
  };
  const cache = {};
  const req = (name) => {
    const key = name.includes('lines') ? 'lines' : name.includes('normalize') ? 'normalize' : 'demo';
    if (!cache[key]) { const m = { exports: {} }; cache[key] = m; sources[key](m, m.exports, req); }
    return cache[key].exports;
  };
  const lines = req('lines'), normalize = req('normalize'), demo = req('demo');
  async function api(url) {
    const p = url.searchParams;
    switch (url.pathname) {
      case '/api/config': return { demo: true, lines: lines.lines, modes: lines.modes };
      case '/api/stops': { const q = (p.get('q') || '').trim(); return { stops: q.length < 2 ? [] : normalize.stops(await demo.stopFinder(q)) }; }
      case '/api/trip': {
        const when = p.get('when') ? Number(p.get('when')) : Date.now();
        const raw = await demo.trip({ from: p.get('from'), to: p.get('to'), when });
        return { fetchedAt: Date.now(), trips: normalize.trips(raw, { now: when }), demo: true };
      }
      default: throw new Error('Not available in the demo');
    }
  }
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url, 'https://demo.local');
    if (!url.pathname.startsWith('/api/')) return realFetch(input, init);
    try { return new Response(JSON.stringify(await api(url)), { status: 200, headers: { 'Content-Type': 'application/json' } }); }
    catch (e) { return new Response(JSON.stringify({ error: e.message }), { status: 404 }); }
  };
  for (const k of ['pushState', 'replaceState']) {
    const orig = history[k].bind(history);
    history[k] = (...a) => { try { orig(...a); } catch { /* sandboxed */ } };
  }
})();
`;

app = app
  .replace(/if \('serviceWorker' in navigator\)[^\n]*\n/, '')
  .replace(/if \(confirm\(([^\n]*)\)\) \{/, 'if (true) {');

html = html
  .replace(/<link rel="stylesheet" href="\/styles.css">/, () => `<style>\n${css}</style>`)
  .replace(/\s*<link rel="manifest"[^>]*>/, '')
  .replace(/\s*<link rel="apple-touch-icon"[^>]*>/, '')
  .replace(/<link rel="icon"[^>]*>/, () => `<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(read('public/icons/icon.svg'))}">`)
  .replace(/(<title>Train Tracker<\/title>)/, '<title>Train Tracker demo</title>\n  <meta name="claude:search" content="A mobile-first train departure tracker for Sydney Trains, Metro and Light Rail, running on made-up demo times. Search two stations to see the next five departures with line colours, platforms, delays and stops, and save regular trips to the home screen. Similar to a commuter timetable or departure board app.">')
  .replace(/Demo mode: made-up times\.[^<]*/, 'Demo: made-up times on a small sample of the network. Live times need the hosted version.')
  .replace(/<script src="\/app.js" type="module"><\/script>/, () => `<script>${shim}</script>\n<script type="module">\n${app}\n</script>`);

fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
fs.writeFileSync(path.join(root, 'dist/demo.html'), html);
console.log('wrote dist/demo.html', html.length, 'bytes');
