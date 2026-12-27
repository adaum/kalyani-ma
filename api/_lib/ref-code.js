'use strict';

// Deterministic, reversible obfuscation for partner referral IDs.
// This hides the raw ID from Blueprint cover hover previews. It is not a
// secret and does not need a database: decode(encode(id)) === id.

const REF_RE = /^[A-Za-z0-9_-]{1,40}$/;
const CODE_RE = /^[a-z0-9]{4,80}$/;
const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';
const KEYS = [
  Buffer.from('kalyani-cover-a', 'utf8'),
  Buffer.from('kalyani-cover-b', 'utf8'),
  Buffer.from('kalyani-cover-c', 'utf8'),
  Buffer.from('kalyani-cover-d', 'utf8'),
];

function sanitizeRef(raw) {
  return String(raw == null ? '' : raw).trim().replace(/[^a-zA-Z0-9_-]/g, '');
}

function isValidRef(ref) {
  return REF_RE.test(String(ref || ''));
}

function mix(bytes, key, nonce) {
  const out = Buffer.alloc(bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    out[i] = bytes[i] ^ key[i % key.length] ^ ((nonce * 17 + i * 31 + 0x5a) & 0xff);
  }
  return out.reverse();
}

function unmix(bytes, key, nonce) {
  const reversed = Buffer.from(bytes).reverse();
  const out = Buffer.alloc(reversed.length);
  for (let i = 0; i < reversed.length; i++) {
    out[i] = reversed[i] ^ key[i % key.length] ^ ((nonce * 17 + i * 31 + 0x5a) & 0xff);
  }
  return out;
}

function bytesToBase36(buf) {
  const hex = `01${Buffer.from(buf).toString('hex')}`;
  return BigInt(`0x${hex}`).toString(36);
}

function base36ToBytes(text) {
  if (!text || /[^0-9a-z]/.test(text)) return null;
  let n = 0n;
  for (const ch of text) {
    const value = ALPHABET.indexOf(ch);
    if (value < 0) return null;
    n = n * 36n + BigInt(value);
  }
  let hex = n.toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  if (!hex.startsWith('01')) return null;
  return Buffer.from(hex.slice(2), 'hex');
}

function checksumChar(body, nonce) {
  let sum = nonce + 7;
  for (let i = 0; i < body.length; i++) {
    sum = (sum * 33 + body.charCodeAt(i) + i) % 36;
  }
  return ALPHABET[sum];
}

function violatesCoverRules(code, ref) {
  const lower = String(code || '').toLowerCase();
  if (!CODE_RE.test(lower)) return true;
  if (lower.includes('ref')) return true;
  if (ref && lower.includes(String(ref).toLowerCase())) return true;
  return false;
}

function encodeWithNonce(ref, nonce) {
  const key = KEYS[nonce % KEYS.length];
  const mixed = mix(Buffer.from(ref, 'utf8'), key, nonce);
  const body = bytesToBase36(mixed);
  return `${ALPHABET[nonce]}${checksumChar(body, nonce)}${body}`;
}

function encodeRef(raw) {
  const ref = String(raw == null ? '' : raw).trim();
  if (!isValidRef(ref)) return '';
  for (let nonce = 0; nonce < ALPHABET.length; nonce++) {
    const code = encodeWithNonce(ref, nonce);
    if (!violatesCoverRules(code, ref)) return code;
  }
  return '';
}

function decodeRef(raw) {
  const code = String(raw == null ? '' : raw).trim().toLowerCase();
  if (!CODE_RE.test(code) || code.includes('ref')) return '';
  const nonce = ALPHABET.indexOf(code[0]);
  if (nonce < 0 || code.length < 3) return '';
  const check = code[1];
  const body = code.slice(2);
  if (!body || checksumChar(body, nonce) !== check) return '';
  const mixed = base36ToBytes(body);
  if (!mixed || mixed.length === 0) return '';
  const plain = unmix(mixed, KEYS[nonce % KEYS.length], nonce).toString('utf8');
  if (!isValidRef(plain)) return '';
  if (encodeRef(plain) !== code) return '';
  return plain;
}

function coverUrlForRef(ref, origin = 'https://www.kalyanima.in') {
  const code = encodeRef(ref);
  return code ? `${origin}/a/${code}` : '';
}

module.exports = {
  REF_RE,
  CODE_RE,
  sanitizeRef,
  isValidRef,
  encodeRef,
  decodeRef,
  coverUrlForRef,
};
