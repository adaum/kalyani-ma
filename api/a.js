const { decodeRef } = require('./_lib/ref-code');

const HOME = 'https://www.kalyanima.in/';

function firstValue(value) {
  if (Array.isArray(value)) return value[0] || '';
  return value == null ? '' : String(value);
}

function requestCode(req) {
  const queryCode = firstValue(req.query && req.query.code).trim();
  if (queryCode) return queryCode;

  const rawUrl = String(req.url || '');
  try {
    const parsed = new URL(rawUrl, 'https://www.kalyanima.in');
    const fromQuery = (parsed.searchParams.get('code') || '').trim();
    if (fromQuery) return fromQuery;
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts[0] === 'a' && parts[1]) return parts[1];
    if (parts[0] === 'api' && parts[1] === 'a' && parts[2]) return parts[2];
  } catch (_) {}
  return '';
}

function attributionLocation(ref) {
  return `${HOME}?ref=${encodeURIComponent(ref)}`;
}

module.exports = function handler(req, res) {
  const ref = decodeRef(requestCode(req));
  const location = ref ? attributionLocation(ref) : HOME;

  res.statusCode = 302;
  res.setHeader('Location', location);
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  if (typeof res.end === 'function') return res.end();
  if (typeof res.status === 'function') return res.status(302);
  return undefined;
};

module.exports.requestCode = requestCode;
module.exports.attributionLocation = attributionLocation;
