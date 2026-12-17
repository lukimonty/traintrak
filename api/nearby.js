// Vercel function for /api/nearby (logic in lib/api.js, shared with the local server).
const { respond } = require('../lib/api');

module.exports = (req, res) => respond(new URL(req.url, 'https://localhost'), res);
