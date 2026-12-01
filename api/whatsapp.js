const crypto = require('crypto');

// WhatsApp Business Cloud API webhook.
//
// GET verifies the Meta callback. POST replies to inbound text, button, and
// interactive messages (button_reply / list_reply) with the Household
// Botanical Blueprint link. Status callbacks and other non-text messages
// (image, audio, video, sticker, location, and so on) are ignored.
//
// After Graph accepts that Blueprint reply, a lead note is emailed to
// leads@kalyanima.in through Brevo. That fetch is not awaited. It is
// handed to waitUntil so the isolate can finish it after the 200.
//
// The signature is an HMAC of the exact request bytes. On the Node helper
// path, Vercel ignores `config.api.bodyParser`, parses JSON into `req.body`,
// and does not leave those bytes on `req.read()`. Production therefore
// enters through GET/POST Web handlers and reads `request.arrayBuffer()`
// before anything parses the body. The parsed object is never re-serialized
// for the HMAC.

const GRAPH_VERSION = 'v21.0';
const DEFAULT_REF = '44405';
const MAX_REF_LENGTH = 32;
const SEEN_LIMIT = 1000;

// Message ids Meta retries against this warm instance. A retry must not
// send a second Blueprint link.
const seenMessageIds = new Set();

function sanitizeRef(value) {
  const clean = String(value == null ? '' : value)
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, MAX_REF_LENGTH);
  return clean || DEFAULT_REF;
}

// Preview pages write "Send Blueprint (Ref: 99999)". Spacing and case vary.
function extractRef(text) {
  const match = String(text == null ? '' : text).match(/\(\s*ref\s*:\s*([^)]*)\)/i);
  if (!match) return DEFAULT_REF;
  return sanitizeRef(match[1]);
}

// Homepage prefill is "Send Blueprint (Ref: 99999, Src: instagram)".
// extractRef is what the Blueprint link uses and is left unchanged.
// Src is not split out there. The lead email reads it with the same
// character rules as the subscribe form: lowercase, [a-z0-9_-], length 1-40.
function extractSource(text) {
  const match = String(text == null ? '' : text).match(/\bsrc\s*:\s*([^\s),]+)/i);
  if (!match) return '';
  const src = match[1].trim().toLowerCase();
  if (!/^[a-z0-9_-]{1,40}$/.test(src)) return '';
  return src;
}

function buildReply(ref) {
  const id = sanitizeRef(ref);
  const url = id === DEFAULT_REF ? 'https://kalyanima.in/api/blueprint' : `https://kalyanima.in/api/blueprint?ref=${encodeURIComponent(id)}`;
  return `Namaste, your Blueprint is here.

Thank you for requesting the Household Botanical Blueprint. Inside, you'll find:
✓  The exact carrier dilution ratios our elders relied on
✓  The 5-second label audit
✓  The 10-second home blot test
✓  How to verify the batch code and expiration date stamped on the bottom of the glass

${url}

Save this guide to your device for quick reference in your kitchen and home—and whenever you are ready for pure, batch-verified oils, your direct wholesale access link is waiting on the final page.
Warmly,
Kalyani`;
}

function remember(id) {
  seenMessageIds.add(id);
  if (seenMessageIds.size <= SEEN_LIMIT) return;
  const oldest = seenMessageIds.values().next().value;
  seenMessageIds.delete(oldest);
}

function resetSeen() {
  seenMessageIds.clear();
}

function headerValue(req, name) {
  const headers = (req && req.headers) || {};
  if (typeof headers.get === 'function') {
    const fromGetter = headers.get(name);
    if (fromGetter) return String(fromGetter);
  }
  const wanted = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() !== wanted || headers[key] == null) continue;
    const value = headers[key];
    return Array.isArray(value) ? String(value[0] ?? '') : String(value);
  }
  return '';
}

function queryValue(req, key) {
  const query = (req && req.query) || {};
  if (Object.prototype.hasOwnProperty.call(query, key) && query[key] != null && typeof query[key] !== 'object') {
    return String(query[key]);
  }
  if (Object.prototype.hasOwnProperty.call(query, key) && Array.isArray(query[key])) {
    return query[key][0] == null ? '' : String(query[key][0]);
  }

  // Some parsers nest hub.mode as query.hub.mode.
  let nested = query;
  for (const part of key.split('.')) {
    if (!nested || typeof nested !== 'object' || Array.isArray(nested)) {
      nested = undefined;
      break;
    }
    nested = nested[part];
  }
  if (typeof nested === 'string' || typeof nested === 'number') return String(nested);

  if (req && req.url) {
    try {
      const value = new URL(req.url, 'https://kalyanima.in').searchParams.get(key);
      if (value != null) return value;
    } catch (_) {
      return '';
    }
  }
  return '';
}

function signatureIsValid(rawBody, signatureHeader, secret) {
  const headerText = String(signatureHeader || '').trim();
  const prefix = 'sha256=';
  if (!headerText.toLowerCase().startsWith(prefix)) return false;
  const providedHex = headerText.slice(prefix.length).toLowerCase();
  const expectedHex = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const provided = Buffer.from(providedHex);
  const expected = Buffer.from(expectedHex);
  if (provided.length !== expected.length) return false;
  return crypto.timingSafeEqual(provided, expected);
}

function readStream(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let settled = false;
    req.on('data', (chunk) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

// Pull bytes already buffered on an ended request. Vercel's helper consumes
// the original stream, then points `req.read` at a PassThrough holding the
// exact body. `data`/`end` on that replay are not synchronous, and waiting
// on them after `readableEnded` can hang when nothing was replayed.
function readBuffered(req) {
  if (!req || typeof req.read !== 'function') return null;
  const chunks = [];
  try {
    let chunk = req.read();
    while (chunk != null) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (buf.length === 0) break;
      chunks.push(buf);
      chunk = req.read();
    }
  } catch (_) {
    return null;
  }
  if (!chunks.length) return null;
  return Buffer.concat(chunks);
}

async function readRawBody(req) {
  if (!req) return null;
  if (req.rawBody != null) {
    return Buffer.isBuffer(req.rawBody) ? req.rawBody : Buffer.from(String(req.rawBody));
  }

  // Touching `req.body` first runs the lazy JSON getter and used to return
  // null here, so the HMAC never saw the bytes Meta signed.
  if (req.readableEnded === true) {
    const replayed = readBuffered(req);
    if (replayed) return replayed;
  }

  let body;
  try {
    body = req.body;
  } catch (_) {
    body = undefined;
  }
  if (Buffer.isBuffer(body)) return body;
  if (typeof body === 'string') return Buffer.from(body);

  const parsedObject = Boolean(body && typeof body === 'object');
  if (!parsedObject && req.readableEnded !== true && typeof req.on === 'function') {
    return readStream(req);
  }
  return null;
}

function bodyKind(req) {
  if (req && req.bodySource) return String(req.bodySource);
  try {
    const body = req && req.body;
    if (body == null) return 'empty';
    if (Buffer.isBuffer(body)) return 'buffer';
    if (typeof body === 'string') return 'string';
    if (typeof body === 'object') return 'object';
    return typeof body;
  } catch (_) {
    return 'unreadable';
  }
}

function logSignatureRejection(req, rawBody, signatureHeader) {
  const found = Buffer.isBuffer(rawBody);
  const length = found ? rawBody.length : 0;
  const signaturePresent = Boolean(String(signatureHeader || '').trim());
  console.error(
    `WhatsApp signature rejected: rawBodyFound=${found} rawBodyLength=${length} signaturePresent=${signaturePresent} bodyKind=${bodyKind(req)}`
  );
}

function parsePayload(rawBody, req) {
  if (rawBody) {
    const text = rawBody.toString('utf8').trim();
    if (!text) return {};
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed;
  }
  if (req && req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  return {};
}

// null means "do not reply". A string (including empty) is replyable text.
function inboundText(message) {
  if (!message || typeof message !== 'object') return null;
  if (message.type === 'text') {
    const body = message.text && message.text.body;
    return typeof body === 'string' ? body : '';
  }
  if (message.type === 'button') {
    const button = message.button || {};
    if (typeof button.text === 'string' && button.text) return button.text;
    if (typeof button.payload === 'string') return button.payload;
    return '';
  }
  if (message.type === 'interactive') {
    const interactive = message.interactive || {};
    const reply = interactive.button_reply || interactive.list_reply;
    if (!reply || typeof reply !== 'object') return null;
    if (typeof reply.title === 'string' && reply.title) return reply.title;
    if (typeof reply.id === 'string') return reply.id;
    return '';
  }
  return null;
}

function listMessages(payload) {
  const found = [];
  const entries = payload && Array.isArray(payload.entry) ? payload.entry : [];
  for (const entry of entries) {
    const changes = entry && Array.isArray(entry.changes) ? entry.changes : [];
    for (const change of changes) {
      const value = change && change.value;
      const messages = value && Array.isArray(value.messages) ? value.messages : [];
      for (const message of messages) found.push(message);
    }
  }
  return found;
}

async function readResponseText(response) {
  try {
    if (response && typeof response.text === 'function') return await response.text();
    if (response && typeof response.json === 'function') {
      const data = await response.json();
      return typeof data === 'string' ? data : JSON.stringify(data ?? {});
    }
  } catch (_) {
    return '';
  }
  return '';
}

async function sendWhatsAppText(to, body) {
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const token = process.env.WHATSAPP_TOKEN;
  if (!phoneNumberId || !token) {
    throw new Error('WhatsApp reply skipped: phone number id or token is not configured');
  }

  const response = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${phoneNumberId}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to,
      type: 'text',
      text: {
        body,
        preview_url: false,
      },
    }),
  });

  if (!response.ok) {
    const detail = await readResponseText(response);
    throw new Error(`WhatsApp send failed (${response.status}): ${String(detail).slice(0, 500)}`);
  }
  await readResponseText(response);
}

function logSendError(err) {
  const secrets = [process.env.WHATSAPP_TOKEN, process.env.WHATSAPP_APP_SECRET].filter(Boolean);
  let text = err && err.message ? String(err.message) : 'send failed';
  for (const secret of secrets) text = text.split(secret).join('[redacted]');
  console.error('WhatsApp reply failed:', text);
}

const BREVO_SMTP_URL = 'https://api.brevo.com/v3/smtp/email';
const LEAD_ADDRESS = 'kalyani@kalyanima.in';
const LEAD_NOTIFY_TO = 'leads@kalyanima.in';

function profileName(payload, phone) {
  const wanted = String(phone || '');
  const entries = payload && Array.isArray(payload.entry) ? payload.entry : [];
  for (const entry of entries) {
    const changes = entry && Array.isArray(entry.changes) ? entry.changes : [];
    for (const change of changes) {
      const contacts = change && change.value && Array.isArray(change.value.contacts)
        ? change.value.contacts
        : [];
      for (const contact of contacts) {
        if (!contact || typeof contact !== 'object') continue;
        const waId = contact.wa_id == null ? '' : String(contact.wa_id);
        if (wanted && waId !== wanted) continue;
        const raw = contact.profile && typeof contact.profile.name === 'string' ? contact.profile.name : '';
        const name = raw.replace(/[\r\n]+/g, ' ').trim();
        if (name) return name;
      }
    }
  }
  return '';
}

function oneLine(value) {
  return String(value == null ? '' : value).replace(/[\r\n]+/g, ' ').trim();
}

function leadEmailText({ phone, name, ref, source }) {
  const lines = [
    'Request channel: WhatsApp',
    '',
    `Phone: ${oneLine(phone)}`,
  ];
  const profile = oneLine(name);
  if (profile) lines.push(`Profile name: ${profile}`);
  lines.push(`REF: ${oneLine(ref)}`);
  lines.push(`SOURCE: ${oneLine(source) || '(none)'}`);
  return lines.join('\n');
}

function logLeadError(message) {
  const secrets = [
    process.env.BREVO_API_KEY,
    process.env.WHATSAPP_TOKEN,
    process.env.WHATSAPP_APP_SECRET,
  ].filter(Boolean);
  let text = String(message || 'send failed');
  for (const secret of secrets) text = text.split(secret).join('[redacted]');
  console.error('Blueprint lead email failed:', text);
}

// Register the in-flight mail without awaiting it. @vercel/functions reads
// the request context Vercel installs. Some runtimes also expose waitUntil
// on the request. Either one lets the isolate finish after EVENT_RECEIVED.
function scheduleAfterResponse(promise, req) {
  const fromRequest = req && req.waitUntil;
  if (typeof fromRequest === 'function') {
    try {
      fromRequest(promise);
    } catch (err) {
      logLeadError(err && err.message ? err.message : 'waitUntil failed');
    }
  }
  try {
    const vercelFunctions = require('@vercel/functions');
    if (vercelFunctions && typeof vercelFunctions.waitUntil === 'function') {
      vercelFunctions.waitUntil(promise);
    }
  } catch (err) {
    logLeadError(err && err.message ? err.message : 'waitUntil failed');
  }
}

// The WhatsApp reply is already accepted. Do not await this promise before
// the 200. A failure here cannot change that reply.
function notifyBlueprintLead(payload, { phone, text, ref, req }) {
  try {
    const apiKey = process.env.BREVO_API_KEY;
    if (!apiKey) {
      console.error('Blueprint lead email skipped: BREVO_API_KEY is not configured');
      return;
    }
    const pending = fetch(BREVO_SMTP_URL, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'api-key': apiKey,
      },
      body: JSON.stringify({
        sender: { email: LEAD_ADDRESS, name: 'Kalyani Ma' },
        to: [{ email: LEAD_NOTIFY_TO }],
        subject: 'New Kalyani Blueprint Lead (WhatsApp)',
        textContent: leadEmailText({
          phone,
          name: profileName(payload, phone),
          ref,
          source: extractSource(text),
        }),
      }),
    }).then(async (response) => {
      const detail = await readResponseText(response);
      if (response && response.ok) return;
      const status = response && response.status ? response.status : 'no-status';
      logLeadError(`${status} ${String(detail).slice(0, 300)}`);
    }).catch((err) => {
      logLeadError(err && err.message ? err.message : 'send failed');
    });
    scheduleAfterResponse(pending, req);
  } catch (err) {
    logLeadError(err && err.message ? err.message : 'send failed');
  }
}

async function replyToInbound(payload, req) {
  for (const message of listMessages(payload)) {
    const text = inboundText(message);
    if (text == null) continue;
    const to = message.from == null ? '' : String(message.from);
    if (!to) continue;
    const id = message.id == null ? '' : String(message.id);
    if (id && seenMessageIds.has(id)) continue;
    if (id) remember(id);
    const ref = extractRef(text);
    try {
      await sendWhatsAppText(to, buildReply(ref));
    } catch (err) {
      logSendError(err);
      continue;
    }
    notifyBlueprintLead(payload, { phone: to, text, ref, req });
  }
}

function sendPlain(res, statusCode, text) {
  if (typeof res.setHeader === 'function') {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  }
  if (typeof res.status === 'function') res.status(statusCode);
  else res.statusCode = statusCode;
  if (typeof res.send === 'function') return res.send(text);
  res.body = text;
  if (typeof res.end === 'function') return res.end(text);
  return res;
}

async function handler(req, res) {
  if (req.method === 'GET') {
    const mode = queryValue(req, 'hub.mode');
    const token = queryValue(req, 'hub.verify_token');
    const challenge = queryValue(req, 'hub.challenge');
    const expected = process.env.WHATSAPP_VERIFY_TOKEN;
    if (mode === 'subscribe' && expected && token === expected) {
      return sendPlain(res, 200, challenge);
    }
    return sendPlain(res, 403, 'Forbidden');
  }

  if (req.method !== 'POST') return sendPlain(res, 405, 'Method not allowed');

  let rawBody;
  try {
    rawBody = await readRawBody(req);
  } catch (_) {
    console.error('WhatsApp webhook could not read the body');
    return sendPlain(res, 400, 'Bad request');
  }

  const secret = process.env.WHATSAPP_APP_SECRET;
  if (secret) {
    const signature = headerValue(req, 'x-hub-signature-256');
    if (!rawBody || !signatureIsValid(rawBody, signature, secret)) {
      logSignatureRejection(req, rawBody, signature);
      return sendPlain(res, 401, 'Invalid signature');
    }
  }

  let payload;
  try {
    payload = parsePayload(rawBody, req);
  } catch (_) {
    console.error('WhatsApp webhook received invalid JSON');
    return sendPlain(res, 400, 'Bad request');
  }

  // Await the send, but always acknowledge a valid payload. Returning an
  // error makes Meta retry, and the runtime would drop work we did not await.
  try {
    await replyToInbound(payload, req);
  } catch (err) {
    logSendError(err);
  }

  return sendPlain(res, 200, 'EVENT_RECEIVED');
}

function queryFromUrl(url) {
  const query = {};
  url.searchParams.forEach((value, key) => {
    if (Object.prototype.hasOwnProperty.call(query, key)) {
      const existing = query[key];
      query[key] = Array.isArray(existing) ? existing.concat(value) : [existing, value];
      return;
    }
    query[key] = value;
  });
  return query;
}

async function callAsNode(req) {
  const res = {
    statusCode: 200,
    body: '',
    headers: {},
    setHeader(name, value) {
      this.headers[String(name).toLowerCase()] = value;
      return this;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    send(payload) {
      this.body = payload;
      return this;
    },
    end(payload) {
      if (payload !== undefined) this.body = payload;
      return this;
    },
  };
  await handler(req, res);
  return new Response(res.body == null ? '' : String(res.body), {
    status: res.statusCode || 200,
    headers: res.headers,
  });
}

// Web handlers. Vercel skips the Node body helpers when GET/POST are
// exported, so `arrayBuffer()` is the exact payload Meta signed.
async function GET(request) {
  const url = new URL(request.url);
  return callAsNode({
    method: 'GET',
    url: `${url.pathname}${url.search}`,
    query: queryFromUrl(url),
    headers: request.headers,
  });
}

async function POST(request) {
  let rawBody;
  try {
    rawBody = Buffer.from(await request.arrayBuffer());
  } catch (_) {
    console.error('WhatsApp webhook could not read the body');
    return new Response('Bad request', {
      status: 400,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  }
  return callAsNode({
    method: 'POST',
    url: new URL(request.url).pathname,
    headers: request.headers,
    rawBody,
    bodySource: 'web',
    waitUntil: typeof request.waitUntil === 'function'
      ? (promise) => request.waitUntil(promise)
      : undefined,
  });
}

// Ignored by the Node runtime (it still parses JSON). The Web POST above
// is what production uses. Kept so a runtime that does honor it leaves
// the stream unread for the default handler.
const config = {
  api: {
    bodyParser: false,
  },
};

handler.GET = GET;
handler.POST = POST;
module.exports = handler;
module.exports.GET = GET;
module.exports.POST = POST;
module.exports.extractRef = extractRef;
module.exports.extractSource = extractSource;
module.exports.buildReply = buildReply;
module.exports.resetSeen = resetSeen;
module.exports.config = config;
