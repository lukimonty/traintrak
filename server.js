// Train Tracker server: serves the web app and proxies the TfNSW Trip Planner APIs,
// keeping the API key off the client and caching responses for 30 seconds.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { respond, DEMO } = require('./lib/api');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC = path.join(__dirname, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png',
};

function send(res, status, body, headers = {}) {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers });
  res.end(data);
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
    await respond(url, res);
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
