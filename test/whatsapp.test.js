const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const handler = require('../api/whatsapp');

const { extractRef, extractSource, buildReply } = handler;

const TOKEN = 'test-whatsapp-token';
const PHONE_NUMBER_ID = '109876543210';
const VERIFY_TOKEN = 'verify-token';
const APP_SECRET = 'test-app-secret';
const GRAPH_URL = `https://graph.facebook.com/v21.0/${PHONE_NUMBER_ID}/messages`;
const BREVO_URL = 'https://api.brevo.com/v3/smtp/email';
const LEAD_KEY = 'xkeysib-test-key';

const savedEnv = {
  WHATSAPP_TOKEN: process.env.WHATSAPP_TOKEN,
  WHATSAPP_PHONE_NUMBER_ID: process.env.WHATSAPP_PHONE_NUMBER_ID,
  WHATSAPP_VERIFY_TOKEN: process.env.WHATSAPP_VERIFY_TOKEN,
  WHATSAPP_APP_SECRET: process.env.WHATSAPP_APP_SECRET,
  BREVO_API_KEY: process.env.BREVO_API_KEY,
};
let originalFetch;

function replyFor(ref) {
  return `Namaste, your Blueprint is here.

Thank you for requesting the Household Botanical Blueprint. Inside, you'll find:
✓  The exact carrier dilution ratios our elders relied on
✓  The 5-second label audit
✓  The 10-second home blot test
✓  How to verify the batch code and expiration date stamped on the bottom of the glass

https://kalyanima.in/api/blueprint?ref=${ref}

Save this guide to your device for quick reference in your kitchen and home—and whenever you are ready for pure, batch-verified oils, your direct wholesale access link is waiting on the final page.
Warmly,
Kalyani`;
}

function mockRes() {
  return {
    statusCode: 0,
    body: undefined,
    headers: {},
    status(code) {
      this.statusCode = code;
      return this;
    },
    setHeader(name, value) {
      this.headers[String(name).toLowerCase()] = value;
      return this;
    },
    send(payload) {
      this.body = payload;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

function installFetch(responder) {
  const calls = [];
  global.fetch = async (url, options = {}) => {
    const call = {
      url: String(url),
      method: options.method || 'GET',
      headers: options.headers || {},
      body: options.body === undefined ? undefined : JSON.parse(options.body),
    };
    calls.push(call);
    const result = (responder && responder(call)) || { status: 200, json: { messages: [{ id: 'wamid.OUT' }] } };
    const json = result.json === undefined ? {} : result.json;
    return {
      ok: result.status >= 200 && result.status < 300,
      status: result.status,
      json: async () => json,
      text: async () => (typeof result.text === 'string' ? result.text : JSON.stringify(json)),
    };
  };
  return calls;
}

function sign(raw, secret) {
  return `sha256=${crypto.createHmac('sha256', secret).update(Buffer.from(raw)).digest('hex')}`;
}

function textMessage(body, id = 'wamid.TEXT') {
  return {
    object: 'whatsapp_business_account',
    entry: [{
      changes: [{
        field: 'messages',
        value: {
          messaging_product: 'whatsapp',
          metadata: { phone_number_id: PHONE_NUMBER_ID },
          messages: [{
            from: '15551234567',
            id,
            timestamp: '1710000000',
            type: 'text',
            text: { body },
          }],
        },
      }],
    }],
  };
}

function postReq(payload, headers) {
  return {
    method: 'POST',
    rawBody: JSON.stringify(payload),
    headers: headers || {},
  };
}

// Mirrors @vercel/node addHelpers: the original stream is already finished,
// req.body is a lazy JSON parse, and the exact bytes are replayed through
// req.read (restoreBody's PassThrough). Whitespace is kept so a
// JSON.stringify of the parsed object would not match the signature.
function vercelJsonRequest(raw, headers) {
  const req = new EventEmitter();
  req.method = 'POST';
  req.readableEnded = true;
  req.headers = Object.assign({ 'content-type': 'application/json' }, headers || {});

  const replicateBody = new PassThrough();
  const on = replicateBody.on.bind(replicateBody);
  const originalOn = req.on.bind(req);
  req.read = replicateBody.read.bind(replicateBody);
  req.on = req.addListener = (name, cb) =>
    (name === 'data' || name === 'end' ? on(name, cb) : originalOn(name, cb));
  replicateBody.write(Buffer.from(raw));
  replicateBody.end();

  Object.defineProperty(req, 'body', {
    configurable: true,
    enumerable: true,
    get() {
      const value = JSON.parse(raw);
      Object.defineProperty(req, 'body', {
        configurable: true,
        enumerable: true,
        writable: true,
        value,
      });
      return value;
    },
  });
  return req;
}

beforeEach(() => {
  originalFetch = global.fetch;
  process.env.WHATSAPP_TOKEN = TOKEN;
  process.env.WHATSAPP_PHONE_NUMBER_ID = PHONE_NUMBER_ID;
  process.env.WHATSAPP_VERIFY_TOKEN = VERIFY_TOKEN;
  delete process.env.WHATSAPP_APP_SECRET;
  delete process.env.BREVO_API_KEY;
  handler.resetSeen();
});

afterEach(() => {
  global.fetch = originalFetch;
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('extractRef and buildReply', () => {
  it('reads (Ref: 99999)', () => {
    assert.equal(extractRef('Send Blueprint (Ref: 99999)'), '99999');
    assert.equal(buildReply('99999'), replyFor('99999'));
  });

  it('accepts a tight and a spaced ref label', () => {
    assert.equal(extractRef('(ref:99999)'), '99999');
    assert.equal(extractRef('( Ref : 99999 )'), '99999');
    assert.equal(extractRef('(REF: ab-12_X)'), 'ab-12_X');
  });

  it('falls back to 44405 when the message has no ref', () => {
    assert.equal(extractRef('Hi Kalyani! Please send me the Household Botanical Blueprint.'), '44405');
    assert.equal(extractRef(''), '44405');
    assert.equal(extractRef(null), '44405');
    assert.equal(buildReply(extractRef('no ref here')), replyFor('44405'));
  });

  it('sanitizes the ref the same way the blueprint route does, and caps the length', () => {
    assert.equal(extractRef('(Ref: 99.05)'), '9905');
    assert.equal(extractRef(`(Ref: ${'a'.repeat(40)})`), 'a'.repeat(32));
    assert.equal(buildReply('99999&phone=1'), replyFor('99999phone1'));
    assert.equal(buildReply('../etc'), replyFor('etc'));
    assert.equal(buildReply(''), replyFor('44405'));
  });

  it('keeps the reply inside the WhatsApp text limit and uses the blueprint API link', () => {
    const longest = buildReply('a'.repeat(40));
    assert.equal(longest.length <= 4096, true);
    assert.match(longest, /https:\/\/kalyanima\.in\/api\/blueprint\?ref=a{32}/);
    assert.equal(longest.includes('/blueprint.pdf'), false);
    assert.equal(longest.includes('<<<download link'), false);
    assert.match(longest, /^Namaste, your Blueprint is here\.\n\nThank you/);
    assert.match(longest, /glass\n\nhttps:\/\/kalyanima\.in\/api\/blueprint\?ref=a{32}\n\nSave this guide/);
    assert.match(longest, /final page\.\nWarmly,\nKalyani$/);
  });
});

describe('GET /api/whatsapp', () => {
  it('returns the challenge as text/plain when the verify token matches', async () => {
    const calls = installFetch();
    const res = mockRes();
    await handler({
      method: 'GET',
      query: {
        'hub.mode': 'subscribe',
        'hub.verify_token': VERIFY_TOKEN,
        'hub.challenge': '1234567890',
      },
    }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body, '1234567890');
    assert.match(res.headers['content-type'], /^text\/plain/);
    assert.equal(calls.length, 0);
  });

  it('returns 403 when the verify token is wrong', async () => {
    const calls = installFetch();
    const res = mockRes();
    await handler({
      method: 'GET',
      query: {
        'hub.mode': 'subscribe',
        'hub.verify_token': 'wrong-token',
        'hub.challenge': '1234567890',
      },
    }, res);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body, 'Forbidden');
    assert.equal(calls.length, 0);
  });

  it('returns 403 when the mode is not subscribe', async () => {
    const res = mockRes();
    await handler({
      method: 'GET',
      query: {
        'hub.mode': 'unsubscribe',
        'hub.verify_token': VERIFY_TOKEN,
        'hub.challenge': '1234567890',
      },
    }, res);
    assert.equal(res.statusCode, 403);
  });

  it('reads a nested hub query and the raw callback URL', async () => {
    const nested = mockRes();
    await handler({
      method: 'GET',
      query: { hub: { mode: 'subscribe', verify_token: VERIFY_TOKEN, challenge: 'nested-ok' } },
    }, nested);
    assert.equal(nested.statusCode, 200);
    assert.equal(nested.body, 'nested-ok');

    const fromUrl = mockRes();
    await handler({
      method: 'GET',
      url: `/api/whatsapp?hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=from-url`,
    }, fromUrl);
    assert.equal(fromUrl.statusCode, 200);
    assert.equal(fromUrl.body, 'from-url');
  });
});

describe('POST /api/whatsapp', () => {
  it('replies to a text message through the Graph API', async () => {
    const calls = installFetch();
    const res = mockRes();
    await handler(postReq(textMessage('Send Blueprint (Ref: 99999)')), res);

    assert.equal(res.statusCode, 200);
    assert.equal(calls.length, 1);
    const call = calls[0];
    assert.equal(call.method, 'POST');
    assert.equal(call.url, GRAPH_URL);
    assert.equal(call.url.includes(TOKEN), false);
    assert.equal(call.headers.Authorization, `Bearer ${TOKEN}`);
    assert.equal(call.headers['Content-Type'], 'application/json');
    assert.deepEqual(call.body, {
      messaging_product: 'whatsapp',
      to: '15551234567',
      type: 'text',
      text: {
        body: replyFor('99999'),
        preview_url: false,
      },
    });
  });

  it('uses 44405 when the text has no ref', async () => {
    const calls = installFetch();
    const res = mockRes();
    await handler(postReq(textMessage('Hi Kalyani! Please send me the Household Botanical Blueprint.', 'wamid.NOREF')), res);
    assert.equal(res.statusCode, 200);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.text.body, replyFor('44405'));
  });

  it('sends nothing for a statuses-only event', async () => {
    const calls = installFetch();
    const res = mockRes();
    await handler(postReq({
      object: 'whatsapp_business_account',
      entry: [{
        changes: [{
          field: 'messages',
          value: {
            messaging_product: 'whatsapp',
            statuses: [{ id: 'wamid.STATUS', status: 'delivered', recipient_id: '15551234567' }],
          },
        }],
      }],
    }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(calls.length, 0);
  });

  it('replies to button and interactive text, and ignores other non-text messages', async () => {
    const calls = installFetch();
    const res = mockRes();
    await handler(postReq({
      entry: [{
        changes: [{
          value: {
            messages: [
              { from: '15550000001', id: 'wamid.IMG', type: 'image', image: { id: 'media' } },
              { from: '15550000002', id: 'wamid.BTN', type: 'button', button: { text: 'Send Blueprint (Ref: 88888)', payload: 'ignored' } },
              {
                from: '15550000003',
                id: 'wamid.LIST',
                type: 'interactive',
                interactive: { type: 'button_reply', button_reply: { id: 'blueprint', title: 'Send Blueprint (Ref: 77777)' } },
              },
            ],
          },
        }],
      }],
    }), res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(calls.map((call) => call.body.to), ['15550000002', '15550000003']);
    assert.equal(calls[0].body.text.body, replyFor('88888'));
    assert.equal(calls[1].body.text.body, replyFor('77777'));
  });

  it('rejects a bad signature with 401 when the app secret is set', async () => {
    process.env.WHATSAPP_APP_SECRET = APP_SECRET;
    const calls = installFetch();
    const res = mockRes();
    const payload = textMessage('Send Blueprint (Ref: 99999)', 'wamid.BADSIG');
    await handler(postReq(payload, { 'X-Hub-Signature-256': `sha256=${'ab'.repeat(32)}` }), res);
    assert.equal(res.statusCode, 401);
    assert.equal(res.body, 'Invalid signature');
    assert.equal(calls.length, 0);
  });

  it('accepts a streamed body when the signature matches', async () => {
    process.env.WHATSAPP_APP_SECRET = APP_SECRET;
    const calls = installFetch();
    const raw = JSON.stringify(textMessage('Send Blueprint (Ref: 99999)', 'wamid.SIGNED'));
    const req = new EventEmitter();
    req.method = 'POST';
    req.headers = { 'X-Hub-Signature-256': sign(raw, APP_SECRET) };
    process.nextTick(() => {
      req.emit('data', Buffer.from(raw));
      req.emit('end');
    });

    const res = mockRes();
    await handler(req, res);
    assert.equal(res.statusCode, 200);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, GRAPH_URL);
    assert.equal(calls[0].body.text.body, replyFor('99999'));
  });

  it('accepts the Vercel replayed raw body when req.body is parsed JSON', async () => {
    process.env.WHATSAPP_APP_SECRET = APP_SECRET;
    const calls = installFetch();
    const compact = JSON.stringify(textMessage('Send Blueprint (Ref: 99999) 🌿', 'wamid.VERCEL'));
    const raw = compact.replace('{', '{ ');
    assert.notEqual(raw, JSON.stringify(JSON.parse(raw)));
    const req = vercelJsonRequest(raw, { 'X-Hub-Signature-256': sign(raw, APP_SECRET) });

    const res = mockRes();
    await handler(req, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body, 'EVENT_RECEIVED');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.to, '15551234567');
    assert.equal(calls[0].body.text.body, replyFor('99999'));
  });

  it('logs a non-secret diagnostic when the Vercel body cannot be verified', async () => {
    process.env.WHATSAPP_APP_SECRET = APP_SECRET;
    const logs = [];
    const originals = ['log', 'info', 'warn', 'error', 'debug'].map((name) => [name, console[name]]);
    for (const [name] of originals) console[name] = (...args) => logs.push(args.join(' '));
    const calls = installFetch();
    const raw = `{ ${JSON.stringify(textMessage('Send Blueprint (Ref: 99999)', 'wamid.VERCELBAD')).slice(1)}`;
    const signature = `sha256=${'cd'.repeat(32)}`;
    try {
      const res = mockRes();
      await handler(vercelJsonRequest(raw, { 'X-Hub-Signature-256': signature }), res);
      assert.equal(res.statusCode, 401);
      assert.equal(res.body, 'Invalid signature');
      assert.equal(calls.length, 0);
      const logged = logs.join('\n');
      assert.match(logged, /WhatsApp signature rejected: rawBodyFound=true rawBodyLength=\d+ signaturePresent=true bodyKind=object/);
      assert.equal(logged.includes(String(Buffer.byteLength(raw))), true);
      assert.equal(logged.includes(APP_SECRET), false);
      assert.equal(logged.includes(signature), false);
      assert.equal(logged.includes('cd'.repeat(8)), false);
    } finally {
      for (const [name, fn] of originals) console[name] = fn;
    }
  });

  it('does not treat a parsed object as the signed bytes', { timeout: 1000 }, async () => {
    process.env.WHATSAPP_APP_SECRET = APP_SECRET;
    const logs = [];
    const originals = ['log', 'info', 'warn', 'error', 'debug'].map((name) => [name, console[name]]);
    for (const [name] of originals) console[name] = (...args) => logs.push(args.join(' '));
    const calls = installFetch();
    const payload = textMessage('Send Blueprint (Ref: 99999)', 'wamid.PARSED');
    const signature = sign(JSON.stringify(payload), APP_SECRET);
    const req = new EventEmitter();
    req.method = 'POST';
    req.readableEnded = true;
    req.headers = {
      'content-type': 'application/json',
      'X-Hub-Signature-256': signature,
    };
    req.body = payload;
    req.read = () => null;

    try {
      const res = mockRes();
      await handler(req, res);
      assert.equal(res.statusCode, 401);
      assert.equal(res.body, 'Invalid signature');
      assert.equal(calls.length, 0);
      const logged = logs.join('\n');
      assert.match(logged, /rawBodyFound=false rawBodyLength=0 signaturePresent=true bodyKind=object/);
      assert.equal(logged.includes(APP_SECRET), false);
      assert.equal(logged.includes(signature), false);
    } finally {
      for (const [name, fn] of originals) console[name] = fn;
    }
  });

  it('returns 200 when the Graph send fails, and does not log the token', async () => {
    const logs = [];
    const originals = ['log', 'info', 'warn', 'error', 'debug'].map((name) => [name, console[name]]);
    for (const [name] of originals) console[name] = (...args) => logs.push(args.join(' '));
    installFetch(() => ({ status: 401, text: `rejected ${TOKEN}` }));
    try {
      const res = mockRes();
      await handler(postReq(textMessage('Send Blueprint (Ref: 99999)', 'wamid.FAIL')), res);
      assert.equal(res.statusCode, 200);
      const logged = logs.join('\n');
      assert.match(logged, /WhatsApp reply failed/);
      assert.equal(logged.includes(TOKEN), false);
      assert.match(logged, /\[redacted\]/);
    } finally {
      for (const [name, fn] of originals) console[name] = fn;
    }
  });

  it('does not send a second reply for a message id it has already seen', async () => {
    const calls = installFetch();
    const payload = textMessage('Send Blueprint (Ref: 99999)', 'wamid.SAME');
    const first = mockRes();
    const second = mockRes();
    await handler(postReq(payload), first);
    await handler(postReq(payload), second);
    assert.equal(first.statusCode, 200);
    assert.equal(second.statusCode, 200);
    assert.equal(calls.length, 1);
  });

  it('disables the Vercel body parser so the signature covers the raw body', () => {
    assert.deepEqual(handler.config, { api: { bodyParser: false } });
    assert.equal(typeof handler.GET, 'function');
    assert.equal(typeof handler.POST, 'function');
  });
});

describe('Web Request handlers', () => {
  it('verifies the callback from the request URL', async () => {
    const calls = installFetch();
    const response = await handler.GET(new Request(
      `https://kalyanima.in/api/whatsapp?hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=from-web`
    ));
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'from-web');
    assert.match(response.headers.get('content-type'), /^text\/plain/);
    assert.equal(calls.length, 0);
  });

  it('checks the HMAC against request.arrayBuffer(), not a re-serialized object', async () => {
    process.env.WHATSAPP_APP_SECRET = APP_SECRET;
    const calls = installFetch();
    const compact = JSON.stringify(textMessage('Send Blueprint (Ref: 99999)', 'wamid.WEB'));
    const raw = compact.replace('{', '{ ');
    assert.notEqual(raw, JSON.stringify(JSON.parse(raw)));

    const ok = await handler.POST(new Request('https://kalyanima.in/api/whatsapp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': sign(raw, APP_SECRET),
      },
      body: raw,
    }));
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), 'EVENT_RECEIVED');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.text.body, replyFor('99999'));

    const resigned = sign(JSON.stringify(JSON.parse(raw)), APP_SECRET);
    const mismatch = await handler.POST(new Request('https://kalyanima.in/api/whatsapp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': resigned,
      },
      body: raw,
    }));
    assert.equal(mismatch.status, 401);
    assert.equal(await mismatch.text(), 'Invalid signature');
    assert.equal(calls.length, 1);
  });

  it('logs that the web body was the signed bytes, without the secret', async () => {
    process.env.WHATSAPP_APP_SECRET = APP_SECRET;
    const logs = [];
    const originals = ['log', 'info', 'warn', 'error', 'debug'].map((name) => [name, console[name]]);
    for (const [name] of originals) console[name] = (...args) => logs.push(args.join(' '));
    installFetch();
    const raw = '{ "object":"whatsapp_business_account","entry":[]}';
    const signature = `sha256=${'ef'.repeat(32)}`;
    try {
      const response = await handler.POST(new Request('https://kalyanima.in/api/whatsapp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-hub-signature-256': signature,
        },
        body: raw,
      }));
      assert.equal(response.status, 401);
      const logged = logs.join('\n');
      assert.match(
        logged,
        new RegExp(`WhatsApp signature rejected: rawBodyFound=true rawBodyLength=${Buffer.byteLength(raw)} signaturePresent=true bodyKind=web`)
      );
      assert.equal(logged.includes(APP_SECRET), false);
      assert.equal(logged.includes(signature), false);
      assert.equal(logged.includes('ef'.repeat(8)), false);
    } finally {
      for (const [name, fn] of originals) console[name] = fn;
    }
  });
});

describe('extractSource', () => {
  it('reads Src from the homepage prefill and leaves extractRef unchanged', () => {
    const text = 'Send Blueprint (Ref: 99999, Src: instagram)';
    assert.equal(extractRef(text), '99999Srcinstagram');
    assert.equal(extractSource(text), 'instagram');
    assert.equal(extractSource('Send Blueprint (Ref: 99999)'), '');
    assert.equal(extractSource('(SRC: IG)'), 'ig');
    assert.equal(extractSource('Src:instagram'), 'instagram');
    assert.equal(extractSource('Src: has.dot'), '');
    assert.equal(extractSource(`Src: ${'a'.repeat(41)}`), '');
    assert.equal(extractSource(''), '');
    assert.equal(extractSource(null), '');
  });
});

function brevoCalls(calls) {
  return calls.filter((call) => call.url === BREVO_URL);
}

function leadTextMessage(body, id, name) {
  const payload = textMessage(body, id);
  if (name) {
    payload.entry[0].changes[0].value.contacts = [
      { profile: { name: 'Other Person' }, wa_id: '19995550000' },
      { profile: { name }, wa_id: '15551234567' },
    ];
  }
  return payload;
}

const VERCEL_REQUEST_CONTEXT = Symbol.for('@vercel/request-context');

function withVercelWaitUntil(waitUntil) {
  const previous = globalThis[VERCEL_REQUEST_CONTEXT];
  globalThis[VERCEL_REQUEST_CONTEXT] = { get: () => ({ waitUntil }) };
  return () => {
    if (previous === undefined) delete globalThis[VERCEL_REQUEST_CONTEXT];
    else globalThis[VERCEL_REQUEST_CONTEXT] = previous;
  };
}

async function promiseIsPending(promise) {
  let settled = false;
  promise.then(() => { settled = true; }, () => { settled = true; });
  await new Promise((resolve) => setImmediate(resolve));
  return settled === false;
}

function captureConsole() {
  const logs = [];
  const originals = ['log', 'info', 'warn', 'error', 'debug'].map((name) => [name, console[name]]);
  for (const [name] of originals) console[name] = (...args) => logs.push(args.join(' '));
  return {
    logs,
    restore() {
      for (const [name, fn] of originals) console[name] = fn;
    },
  };
}

describe('Blueprint lead email', () => {
  it('emails after Graph accepts the text Blueprint reply, without waiting on Brevo', async () => {
    process.env.BREVO_API_KEY = LEAD_KEY;
    let release;
    const released = new Promise((resolve) => {
      release = resolve;
    });
    const calls = [];
    global.fetch = (url, options = {}) => {
      const call = {
        url: String(url),
        method: options.method || 'GET',
        headers: options.headers || {},
        body: options.body === undefined ? undefined : JSON.parse(options.body),
      };
      calls.push(call);
      if (call.url === BREVO_URL) {
        return released.then(() => ({
          ok: true,
          status: 201,
          json: async () => ({ messageId: '<lead@brevo>' }),
          text: async () => '{}',
        }));
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ messages: [{ id: 'wamid.OUT' }] }),
        text: async () => '{}',
      });
    };

    const waited = [];
    const req = postReq(leadTextMessage('Send Blueprint (Ref: 99999, Src: Instagram)', 'wamid.LEAD', 'Ada\nLovelace'));
    req.waitUntil = (promise) => { waited.push(promise); };
    const res = mockRes();
    try {
      const outcome = await Promise.race([
        handler(req, res).then(() => 'done'),
        new Promise((resolve) => setTimeout(() => resolve('blocked'), 400)),
      ]);
      assert.equal(outcome, 'done');
      assert.equal(res.statusCode, 200);
      assert.equal(res.body, 'EVENT_RECEIVED');
      assert.equal(waited.length, 1);
      assert.equal(await promiseIsPending(waited[0]), true);

      const graph = calls.filter((call) => call.url === GRAPH_URL);
      const brevo = brevoCalls(calls);
      assert.equal(graph.length, 1);
      assert.equal(brevo.length, 1);
      assert.equal(graph[0].body.type, 'text');
      assert.equal(graph[0].body.interactive, undefined);
      assert.equal(graph[0].body.text.body, replyFor('99999SrcInstagram'));
      assert.equal(graph[0].body.text.preview_url, false);

      const mail = brevo[0];
      assert.equal(mail.method, 'POST');
      assert.equal(mail.url.includes(LEAD_KEY), false);
      assert.equal(mail.headers['api-key'], LEAD_KEY);
      assert.equal(mail.headers.accept, 'application/json');
      assert.equal(mail.headers['content-type'], 'application/json');
      assert.equal(mail.body.sender.email, 'kalyani@kalyanima.in');
      assert.deepEqual(mail.body.to, [{ email: 'kalyani@kalyanima.in' }]);
      assert.equal(mail.body.subject, 'New Kalyani Blueprint Lead (WhatsApp)');
      assert.equal(mail.body.subject.startsWith('New Kalyani Blueprint Lead (WhatsApp)'), true);
      const lines = mail.body.textContent.split('\n');
      assert.equal(lines[0], 'Request channel: WhatsApp');
      assert.equal(lines.includes('Phone: 15551234567'), true);
      assert.equal(lines.includes('Profile name: Ada Lovelace'), true);
      assert.equal(lines.includes('REF: 99999SrcInstagram'), true);
      assert.equal(lines.includes('SOURCE: instagram'), true);
      assert.equal(mail.body.textContent.includes('Other Person'), false);
      assert.equal(JSON.stringify(mail.body).includes(LEAD_KEY), false);
    } finally {
      release();
    }
  });

  it('registers the pending Brevo send with @vercel/functions from the Web POST', async () => {
    process.env.BREVO_API_KEY = LEAD_KEY;
    let release;
    const released = new Promise((resolve) => { release = resolve; });
    const calls = [];
    const fromPackage = [];
    const fromRequest = [];
    global.fetch = (url, options = {}) => {
      const call = {
        url: String(url),
        method: options.method || 'GET',
        headers: options.headers || {},
        body: options.body === undefined ? undefined : JSON.parse(options.body),
      };
      calls.push(call);
      if (call.url === BREVO_URL) {
        return released.then(() => ({
          ok: true,
          status: 201,
          json: async () => ({ messageId: '<lead@brevo>' }),
          text: async () => '{}',
        }));
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ messages: [{ id: 'wamid.OUT' }] }),
        text: async () => '{}',
      });
    };
    const restore = withVercelWaitUntil((promise) => { fromPackage.push(promise); });
    const raw = JSON.stringify(textMessage('Send Blueprint (Ref: 99999)', 'wamid.WEBWAIT'));
    const request = new Request('https://kalyanima.in/api/whatsapp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: raw,
    });
    request.waitUntil = (promise) => { fromRequest.push(promise); };
    try {
      const outcome = await Promise.race([
        handler.POST(request).then((response) => response),
        new Promise((resolve) => setTimeout(() => resolve('blocked'), 400)),
      ]);
      assert.notEqual(outcome, 'blocked');
      assert.equal(outcome.status, 200);
      assert.equal(await outcome.text(), 'EVENT_RECEIVED');
      assert.equal(fromPackage.length, 1);
      assert.equal(fromRequest.length, 1);
      assert.equal(fromPackage[0], fromRequest[0]);
      assert.equal(await promiseIsPending(fromPackage[0]), true);
      const graph = calls.find((call) => call.url === GRAPH_URL);
      assert.equal(graph.body.type, 'text');
      assert.equal(graph.body.text.body, replyFor('99999'));
    } finally {
      restore();
      release();
    }
  });

  it('omits the profile name when the webhook has none', async () => {
    process.env.BREVO_API_KEY = LEAD_KEY;
    const calls = installFetch();
    const res = mockRes();
    await handler(postReq(textMessage('Hi Kalyani! Please send me the Household Botanical Blueprint.', 'wamid.NONAME')), res);
    assert.equal(res.statusCode, 200);
    const mail = brevoCalls(calls)[0];
    const lines = mail.body.textContent.split('\n');
    assert.equal(lines[0], 'Request channel: WhatsApp');
    assert.equal(lines.includes('Phone: 15551234567'), true);
    assert.equal(lines.some((line) => line.startsWith('Profile name:')), false);
    assert.equal(lines.includes('REF: 44405'), true);
    assert.equal(lines.includes('SOURCE: (none)'), true);
    assert.equal(calls.filter((call) => call.url === GRAPH_URL)[0].body.text.body.includes('https://kalyanima.in/api/blueprint'), true);
  });

  it('does not email when no Blueprint link is sent', async () => {
    process.env.BREVO_API_KEY = LEAD_KEY;
    const calls = installFetch();
    const res = mockRes();
    await handler(postReq({
      object: 'whatsapp_business_account',
      entry: [{
        changes: [{
          value: {
            contacts: [{ profile: { name: 'Andrew' }, wa_id: '15551234567' }],
            statuses: [{ id: 'wamid.STATUS', status: 'delivered', recipient_id: '15551234567' }],
          },
        }],
      }],
    }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(calls.length, 0);

    const image = mockRes();
    await handler(postReq({
      entry: [{
        changes: [{
          value: {
            messages: [{ from: '15550000001', id: 'wamid.IMGLEAD', type: 'image', image: { id: 'media' } }],
          },
        }],
      }],
    }), image);
    assert.equal(image.statusCode, 200);
    assert.equal(calls.length, 0);
  });

  it('does not email when the Graph send fails', async () => {
    process.env.BREVO_API_KEY = LEAD_KEY;
    const calls = installFetch(() => ({ status: 401, text: 'rejected' }));
    const waited = [];
    const restore = withVercelWaitUntil((promise) => { waited.push(promise); });
    const req = postReq(textMessage('Send Blueprint (Ref: 99999)', 'wamid.GRAPHFAIL'));
    req.waitUntil = (promise) => { waited.push(promise); };
    const res = mockRes();
    try {
      await handler(req, res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.body, 'EVENT_RECEIVED');
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, GRAPH_URL);
      assert.equal(waited.length, 0);
    } finally {
      restore();
    }
  });

  it('does not email a second time for a message id it has already seen', async () => {
    process.env.BREVO_API_KEY = LEAD_KEY;
    const calls = installFetch();
    const payload = textMessage('Send Blueprint (Ref: 88888)', 'wamid.LEADONCE');
    await handler(postReq(payload), mockRes());
    await handler(postReq(payload), mockRes());
    assert.equal(calls.filter((call) => call.url === GRAPH_URL).length, 1);
    assert.equal(brevoCalls(calls).length, 1);
  });

  it('does not email when the signature is rejected', async () => {
    process.env.BREVO_API_KEY = LEAD_KEY;
    process.env.WHATSAPP_APP_SECRET = APP_SECRET;
    const calls = installFetch();
    const res = mockRes();
    await handler(postReq(textMessage('Send Blueprint (Ref: 99999)', 'wamid.LEADSIG'), {
      'X-Hub-Signature-256': `sha256=${'ab'.repeat(32)}`,
    }), res);
    assert.equal(res.statusCode, 401);
    assert.equal(calls.length, 0);
  });

  it('returns 200 when Brevo fails, and does not log the key', async () => {
    process.env.BREVO_API_KEY = LEAD_KEY;
    const consoleCapture = captureConsole();
    global.fetch = async (url) => {
      if (String(url) === BREVO_URL) {
        return {
          ok: false,
          status: 401,
          json: async () => ({ message: `bad key ${LEAD_KEY}` }),
          text: async () => `bad key ${LEAD_KEY}`,
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ messages: [{ id: 'wamid.OUT' }] }),
        text: async () => '{}',
      };
    };
    try {
      const res = mockRes();
      await handler(postReq(textMessage('Send Blueprint (Ref: 99999)', 'wamid.BREVOFAIL')), res);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(res.statusCode, 200);
      assert.equal(res.body, 'EVENT_RECEIVED');
      const logged = consoleCapture.logs.join('\n');
      assert.match(logged, /Blueprint lead email failed/);
      assert.match(logged, /\[redacted\]/);
      assert.equal(logged.includes(LEAD_KEY), false);
    } finally {
      consoleCapture.restore();
    }
  });

  it('returns 200 when the Brevo request rejects', async () => {
    process.env.BREVO_API_KEY = LEAD_KEY;
    const consoleCapture = captureConsole();
    global.fetch = async (url) => {
      if (String(url) === BREVO_URL) throw new Error(`network down ${LEAD_KEY}`);
      return {
        ok: true,
        status: 200,
        json: async () => ({}),
        text: async () => '{}',
      };
    };
    try {
      const res = mockRes();
      await handler(postReq(textMessage('Send Blueprint (Ref: 77777)', 'wamid.BREVOREJECT')), res);
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(res.statusCode, 200);
      assert.equal(res.body, 'EVENT_RECEIVED');
      const logged = consoleCapture.logs.join('\n');
      assert.match(logged, /Blueprint lead email failed/);
      assert.equal(logged.includes(LEAD_KEY), false);
    } finally {
      consoleCapture.restore();
    }
  });

  it('does not call Brevo when the key is unset', async () => {
    delete process.env.BREVO_API_KEY;
    const calls = installFetch();
    const res = mockRes();
    await handler(postReq(textMessage('Send Blueprint (Ref: 99999)', 'wamid.NOKEY')), res);
    assert.equal(res.statusCode, 200);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, GRAPH_URL);
    assert.equal(calls[0].body.text.body, replyFor('99999'));
  });
});

describe('preview WhatsApp link and middleware', () => {
  it('builds wa.me with the recipient number from one constant', () => {
    const html = fs.readFileSync(path.join(__dirname, '../preview-k92x/index.html'), 'utf8');
    assert.match(html, /const WHATSAPP_NUMBER = "14303404160"/);
    assert.match(html, /a\.href = `https:\/\/wa\.me\/\$\{WHATSAPP_NUMBER\}\?text=\$\{msg\}`/);
    assert.match(html, /id="blueprintWaBtn" href="https:\/\/wa\.me\/14303404160\?/);
    assert.doesNotMatch(html, /a\.href = `https:\/\/wa\.me\/\?text=/);
  });

  it('does not put the staging gate in front of /api/whatsapp', () => {
    const middleware = fs.readFileSync(path.join(__dirname, '../middleware.js'), 'utf8');
    assert.match(middleware, /matcher:\s*'\/preview-k92x\/:path\*'/);
    assert.doesNotMatch(middleware, /\/api\/whatsapp/);
  });
});
