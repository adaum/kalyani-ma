const crypto = require('crypto');

// Brevo inbound parsing posts batches of parsed mail here.
// Mail to info@kalyanima.in is forwarded to partner@reply.kalyanima.in,
// which Brevo turns into {"items":[...]} and delivers to this endpoint.
// A qualifying sender is upserted onto the partner-inquiry list so that
// list's "contact added" workflow can send the auto-reply.
//
// Writes use BREVO_PARTNER_LIST_ID (default 6, Kalyani Partner Inquiries).
// The newsletter list (5) is not a target of this endpoint.

const BREVO_API = 'https://api.brevo.com/v3';
const SPAM_SCORE_THRESHOLD = 5;
const RATE_LIMIT_MS = 24 * 60 * 60 * 1000;
const DEFAULT_PARTNER_LIST_ID = 6;
const NEWSLETTER_LIST_ID = 5;
const SUBJECT_PHRASE = 'how the kalyani sharing system works';
const BLOCKED_DOMAINS = [
  'kalyanima.in',
  'reply.kalyanima.in',
  'zhcfoundry.com',
  'gozhc.com',
];
const LOCAL_PART_TOKENS = ['noreply', 'no-reply', 'donotreply', 'bounce'];
const SKIP_REASONS = ['subject', 'spam', 'sender', 'autoresponder', 'rate_limited'];

function toTitleCaseWord(value) {
  return String(value)
    .toLowerCase()
    .replace(/(^|['\u2018\u2019-])(\p{L})/gu, (_, boundary, letter) => boundary + letter.toUpperCase());
}

// First word only. Omit unless that word is letters, with an optional hyphen or apostrophe.
function firstNameFrom(name) {
  if (typeof name !== 'string') return '';
  const first = name.trim().split(/\s+/)[0] || '';
  if (!/^[\p{L}'\u2018\u2019-]+$/u.test(first)) return '';
  if (!/\p{L}/u.test(first)) return '';
  return toTitleCaseWord(first);
}

// Fwd:/Fw: are stripped before the phrase is matched, so a forwarded
// inquiry still qualifies. Reply prefixes (Re:, AW:, Sv:, etc.) are not
// stripped: a reply is ignored so answering the auto-reply does not
// trigger it again after the 24 hour window.
const REPLY_PREFIX = /^(?:re|aw|sv|vs|antw|rif|res|odp)(?:\[\d+\])?\s*:\s*/i;
const FORWARD_PREFIX = /^(?:fwd|fw)\s*:\s*/i;

function stripForwardPrefixes(subject) {
  if (typeof subject !== 'string') return '';
  let value = subject.trim();
  for (let i = 0; i < 10; i += 1) {
    const next = value.replace(FORWARD_PREFIX, '').trim();
    if (next === value) break;
    value = next;
  }
  return value;
}

function subjectQualifies(subject) {
  const stripped = stripForwardPrefixes(subject);
  if (!stripped || REPLY_PREFIX.test(stripped)) return false;
  return stripped.toLowerCase().includes(SUBJECT_PHRASE);
}

function coerceScore(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'string' && raw.trim() !== '') {
    const score = Number(raw);
    return Number.isFinite(score) ? score : null;
  }
  return null;
}

// Docs describe Spam.Score. Brevo's sample payload sends SpamScore. Prefer Spam.Score.
function readSpamScore(item) {
  if (!item || typeof item !== 'object') return null;
  if (item.Spam && typeof item.Spam === 'object') {
    const score = coerceScore(item.Spam.Score);
    if (score !== null) return score;
  }
  return coerceScore(item.SpamScore);
}

function bareAddress(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  const wrapped = trimmed.match(/<([^<>\s]+)>/);
  return (wrapped ? wrapped[1] : trimmed).trim();
}

function normalizeEmail(value) {
  const email = bareAddress(value).toLowerCase();
  if (!email || email.length > 254) return '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return '';
  return email;
}

function mailboxAddress(mailbox) {
  if (!mailbox) return '';
  if (typeof mailbox === 'string') return normalizeEmail(mailbox);
  if (Array.isArray(mailbox)) {
    for (const entry of mailbox) {
      const email = mailboxAddress(entry);
      if (email) return email;
    }
    return '';
  }
  if (typeof mailbox === 'object') return normalizeEmail(mailbox.Address || mailbox.address || '');
  return '';
}

// Reply-To when that address is usable, otherwise From.
function chooseSender(item) {
  const replyTo = mailboxAddress(item && item.ReplyTo);
  if (replyTo) return replyTo;
  return mailboxAddress(item && item.From);
}

function domainBlocked(domain) {
  return BLOCKED_DOMAINS.some((blocked) => domain === blocked || domain.endsWith(`.${blocked}`));
}

function localBlocked(local) {
  if (/^(?:mailer-daemon|postmaster)(?:$|[+.\-_])/.test(local)) return true;
  return LOCAL_PART_TOKENS.some((token) => local.includes(token));
}

function senderBlocked(email) {
  const at = email.lastIndexOf('@');
  if (at <= 0) return true;
  return localBlocked(email.slice(0, at)) || domainBlocked(email.slice(at + 1));
}

function addHeader(map, name, value) {
  const key = String(name || '').trim().toLowerCase();
  if (!key) return;
  if (!map.has(key)) map.set(key, []);
  if (Array.isArray(value)) {
    for (const entry of value) map.get(key).push(String(entry ?? ''));
    return;
  }
  if (value !== undefined) map.get(key).push(String(value ?? ''));
}

// Brevo sends Headers as an object. Values are a string, or an array when repeated.
// An array of "Name: value" lines is accepted as well.
function headerMap(headers) {
  const map = new Map();
  if (!headers) return map;
  if (Array.isArray(headers)) {
    for (const entry of headers) {
      if (typeof entry === 'string') {
        const idx = entry.indexOf(':');
        if (idx === -1) continue;
        addHeader(map, entry.slice(0, idx), entry.slice(idx + 1).trim());
      } else if (entry && typeof entry === 'object') {
        addHeader(map, entry.Name || entry.name, entry.Value ?? entry.value ?? '');
      }
    }
    return map;
  }
  if (typeof headers === 'object') {
    for (const [name, value] of Object.entries(headers)) addHeader(map, name, value);
  }
  return map;
}

function firstToken(value) {
  return String(value).trim().toLowerCase().split(/[;\s,]+/)[0] || '';
}

function autoresponderHeaders(headers) {
  const map = headerMap(headers);
  if (map.has('auto-submitted')) {
    const values = map.get('auto-submitted');
    const blocks = values.length === 0 || values.some((value) => firstToken(value) !== 'no');
    if (blocks) return true;
  }
  const precedence = map.get('precedence') || [];
  if (precedence.some((value) => {
    const token = firstToken(value);
    return token === 'bulk' || token === 'junk' || token === 'list';
  })) {
    return true;
  }
  // Hyphenated spellings are the names mail software actually writes.
  const autoNames = ['x-autoreply', 'x-autorespond', 'x-auto-reply', 'x-auto-respond'];
  return autoNames.some((name) => map.has(name));
}

// Payload-only decision. Rate limiting needs the Brevo contact and stays separate.
function decideInboundItem(item) {
  const record = item && typeof item === 'object' ? item : {};
  const email = chooseSender(record);
  const skip = (reason) => (
    email ? { action: 'skip', reason, email } : { action: 'skip', reason }
  );

  if (!subjectQualifies(record.Subject)) return skip('subject');
  const score = readSpamScore(record);
  if (score !== null && score >= SPAM_SCORE_THRESHOLD) return skip('spam');
  if (autoresponderHeaders(record.Headers)) return skip('autoresponder');
  if (!email || senderBlocked(email)) return skip('sender');

  const firstName = firstNameFrom(record.From && record.From.Name);
  const decision = { action: 'qualify', email };
  if (firstName) decision.firstName = firstName;
  return decision;
}

function onList(contact, listId) {
  const ids = Array.isArray(contact && contact.listIds) ? contact.listIds : [];
  return ids.map(Number).includes(Number(listId));
}

function shouldRateLimit(contact, listId, now = Date.now()) {
  if (!onList(contact, listId)) return false;
  const modifiedAt = Date.parse(contact && contact.modifiedAt);
  if (!Number.isFinite(modifiedAt)) return false;
  return now - modifiedAt < RATE_LIMIT_MS;
}

function partnerListId() {
  const raw = process.env.BREVO_PARTNER_LIST_ID;
  const listId = raw === undefined || String(raw).trim() === ''
    ? DEFAULT_PARTNER_LIST_ID
    : Number(String(raw).trim());
  if (!Number.isInteger(listId) || listId <= 0 || listId === NEWSLETTER_LIST_ID) {
    const error = new Error('Invalid partner list id');
    error.status = 500;
    throw error;
  }
  return listId;
}

function brevoHeaders() {
  return {
    accept: 'application/json',
    'content-type': 'application/json',
    'api-key': process.env.BREVO_API_KEY,
  };
}

function brevoError(status) {
  const error = new Error('Brevo request failed');
  error.status = status;
  return error;
}

async function brevoFetch(path, { method = 'GET', body } = {}) {
  const init = { method, headers: brevoHeaders() };
  if (body !== undefined) init.body = JSON.stringify(body);
  return fetch(`${BREVO_API}${path}`, init);
}

async function readJson(res) {
  return res.json().catch(() => ({}));
}

function contactPath(email) {
  return `/contacts/${encodeURIComponent(email)}?identifierType=email_id`;
}

function sameEmail(left, right) {
  return String(left).trim().toLowerCase() === String(right).trim().toLowerCase();
}

// Same success/failure shapes as api/subscribe.js. Brevo nests these under
// `contacts`, and some responses place them at the top level.
function listedEmails(data, key) {
  const groups = [];
  if (data && Array.isArray(data[key])) groups.push(data[key]);
  if (data && data.contacts && Array.isArray(data.contacts[key])) groups.push(data.contacts[key]);
  return groups.flat().filter((item) => typeof item === 'string');
}

function membershipConfirmed(data, email) {
  const succeeded = listedEmails(data, 'success').some((item) => sameEmail(item, email));
  const failed = listedEmails(data, 'failure').some((item) => sameEmail(item, email));
  return succeeded && !failed;
}

async function addToPartnerList({ email, firstName }, listId) {
  if (listId === NEWSLETTER_LIST_ID) throw brevoError(500);

  const existingRes = await brevoFetch(contactPath(email));
  let existing = null;
  if (existingRes.status === 404) {
    await readJson(existingRes);
  } else if (!existingRes.ok) {
    await readJson(existingRes);
    throw brevoError(existingRes.status);
  } else {
    existing = await readJson(existingRes);
    if (shouldRateLimit(existing, listId)) return 'rate_limited';
  }

  const upsertBody = { email, updateEnabled: true };
  if (firstName) upsertBody.attributes = { FIRSTNAME: firstName };
  const upserted = await brevoFetch('/contacts', { method: 'POST', body: upsertBody });
  if (!upserted.ok) {
    await readJson(upserted);
    throw brevoError(upserted.status);
  }
  await readJson(upserted);

  // Adding someone who is already on the list does not fire "contact added".
  // Remove that address, confirm it, then add it back. Never send {"all": true}.
  if (existing && onList(existing, listId)) {
    const removed = await brevoFetch(`/contacts/lists/${listId}/contacts/remove`, {
      method: 'POST',
      body: { emails: [email] },
    });
    if (!removed.ok) {
      await readJson(removed);
      throw brevoError(removed.status);
    }
    const removedData = await readJson(removed);
    if (!membershipConfirmed(removedData, email)) throw brevoError(502);
  }

  const added = await brevoFetch(`/contacts/lists/${listId}/contacts/add`, {
    method: 'POST',
    body: { emails: [email] },
  });
  if (!added.ok) {
    await readJson(added);
    throw brevoError(added.status);
  }
  const addedData = await readJson(added);
  if (!membershipConfirmed(addedData, email)) throw brevoError(502);
  return 'added';
}

function keyMatches(provided, expected) {
  if (!provided || !expected) return false;
  const a = crypto.createHash('sha256').update(String(provided), 'utf8').digest();
  const b = crypto.createHash('sha256').update(String(expected), 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

function providedKey(req) {
  const query = req && req.query;
  if (query && Object.prototype.hasOwnProperty.call(query, 'key')) {
    return typeof query.key === 'string' ? query.key : '';
  }
  const url = req && typeof req.url === 'string' ? req.url : '';
  if (!url) return '';
  try {
    return new URL(url, 'https://kalyanima.in').searchParams.get('key') || '';
  } catch {
    return '';
  }
}

function authorized(req) {
  return keyMatches(providedKey(req), process.env.INBOUND_WEBHOOK_SECRET);
}

function itemsFrom(body) {
  let value = body;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== 'object' || !Array.isArray(value.items)) return null;
  return value.items;
}

function emptySummary(received) {
  const reasons = {};
  for (const reason of SKIP_REASONS) reasons[reason] = 0;
  return { received, added: 0, skipped: 0, reasons };
}

function logDecision(fields) {
  const entry = { source: 'inbound', action: fields.action };
  if (fields.reason) entry.reason = fields.reason;
  if (fields.email) entry.email = fields.email;
  console.log(JSON.stringify(entry));
}

function logError(err) {
  const entry = { source: 'inbound', action: 'error' };
  if (err && err.status) entry.status = err.status;
  if (err && err.email) entry.email = err.email;
  console.error(JSON.stringify(entry));
}

async function handler(req, res) {
  if (!req || req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  if (!authorized(req)) {
    logDecision({ action: 'reject', reason: 'unauthorized' });
    return res.status(401).json({ error: 'Unauthorized' });
  }

  let listId;
  try {
    listId = partnerListId();
  } catch (err) {
    logError(err);
    return res.status(500).json({ error: 'Server error connecting to email service.' });
  }

  const items = itemsFrom(req.body);
  if (!items) {
    logDecision({ action: 'skip', reason: 'invalid_payload' });
    return res.status(200).json(emptySummary(0));
  }

  const summary = emptySummary(items.length);
  try {
    for (const item of items) {
      const decision = decideInboundItem(item);
      if (decision.action === 'skip') {
        summary.skipped += 1;
        summary.reasons[decision.reason] += 1;
        logDecision({ action: 'skip', reason: decision.reason, email: decision.email });
        continue;
      }
      let outcome;
      try {
        outcome = await addToPartnerList(decision, listId);
      } catch (err) {
        if (err && !err.email) err.email = decision.email;
        throw err;
      }
      if (outcome === 'rate_limited') {
        summary.skipped += 1;
        summary.reasons.rate_limited += 1;
        logDecision({ action: 'skip', reason: 'rate_limited', email: decision.email });
        continue;
      }
      summary.added += 1;
      logDecision({ action: 'add', email: decision.email });
    }
  } catch (err) {
    logError(err);
    return res.status(500).json({ error: 'Server error connecting to email service.' });
  }

  return res.status(200).json(summary);
}

module.exports = handler;
module.exports.decideInboundItem = decideInboundItem;
module.exports.shouldRateLimit = shouldRateLimit;
module.exports.SPAM_SCORE_THRESHOLD = SPAM_SCORE_THRESHOLD;
module.exports.RATE_LIMIT_MS = RATE_LIMIT_MS;
