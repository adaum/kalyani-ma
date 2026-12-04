const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const handler = require('../api/inbound');

const { decideInboundItem, shouldRateLimit, SPAM_SCORE_THRESHOLD, RATE_LIMIT_MS } = handler;

const PHRASE = 'How the Kalyani Sharing System Works';
const SECRET = 'test-inbound-secret';
const FAKE_KEY = 'test-brevo-key';
const BODY_TOKEN = 'UNIQUE_BODY_TOKEN';
const SUBJECT_TOKEN = 'UNIQUE_SUBJECT_TOKEN';
const ATTACHMENT_TOKEN = 'UNIQUE_ATTACHMENT_TOKEN';

const savedEnv = {
  BREVO_API_KEY: process.env.BREVO_API_KEY,
  BREVO_LIST_ID: process.env.BREVO_LIST_ID,
  BREVO_PARTNER_LIST_ID: process.env.BREVO_PARTNER_LIST_ID,
  INBOUND_WEBHOOK_SECRET: process.env.INBOUND_WEBHOOK_SECRET,
};

let originalFetch;
let originalLog;
let originalError;
let logs;
let errors;

function item(overrides = {}) {
  return {
    From: { Name: 'Ada Lovelace', Address: 'ada@example.com' },
    To: [{ Name: '', Address: 'partner@reply.kalyanima.in' }],
    ReplyTo: null,
    Subject: `${PHRASE} ${SUBJECT_TOKEN}`,
    Spam: { Score: 1.2 },
    Headers: { 'Auto-Submitted': 'no' },
    RawTextBody: BODY_TOKEN,
    RawHtmlBody: `<p>${BODY_TOKEN}</p>`,
    Attachments: [{ Name: 'note.pdf', DownloadToken: ATTACHMENT_TOKEN }],
    ...overrides,
  };
}

function mockRes() {
  return {
    statusCode: 0,
    body: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

function callSummary(call) {
  const url = new URL(call.url);
  return `${call.method} ${url.pathname}${url.search}`;
}

function pathname(call) {
  return new URL(call.url).pathname;
}

function installFetch(responder) {
  const calls = [];
  global.fetch = async (url, options = {}) => {
    const call = {
      url: String(url),
      method: options.method || 'GET',
      headers: options.headers,
      body: options.body === undefined ? undefined : JSON.parse(options.body),
    };
    calls.push(call);
    const result = responder(call) || { status: 599, json: { message: 'unmocked' } };
    return {
      ok: result.status >= 200 && result.status < 300,
      status: result.status,
      json: async () => {
        if (result.throwJson) throw new Error('empty body');
        return result.json;
      },
    };
  };
  return calls;
}

function contact(email, extra = {}) {
  return {
    email,
    id: 42,
    emailBlacklisted: false,
    listIds: [],
    attributes: {},
    ...extra,
  };
}

function nestedResult(email, { failure = false } = {}) {
  return {
    contacts: {
      success: failure ? [] : [email],
      failure: failure ? [email] : [],
    },
  };
}

function post(body, { key = SECRET, url } = {}) {
  const req = { method: 'POST', body };
  if (url) req.url = url;
  else req.query = { key };
  return req;
}

function loggedText() {
  return logs.concat(errors).join('\n');
}

function assertNoPayloadLeak() {
  const text = loggedText();
  assert.equal(text.includes(BODY_TOKEN), false);
  assert.equal(text.includes(SUBJECT_TOKEN), false);
  assert.equal(text.includes(ATTACHMENT_TOKEN), false);
  assert.equal(text.includes(SECRET), false);
  assert.equal(text.includes(FAKE_KEY), false);
}

function counts(received, added, reasons) {
  return {
    received,
    added,
    skipped: received - added,
    reasons: {
      subject: 0,
      spam: 0,
      sender: 0,
      autoresponder: 0,
      rate_limited: 0,
      ...reasons,
    },
  };
}

beforeEach(() => {
  originalFetch = global.fetch;
  originalLog = console.log;
  originalError = console.error;
  logs = [];
  errors = [];
  console.log = (...args) => logs.push(args.map(String).join(' '));
  console.error = (...args) => errors.push(args.map(String).join(' '));
  process.env.BREVO_API_KEY = FAKE_KEY;
  process.env.INBOUND_WEBHOOK_SECRET = SECRET;
  delete process.env.BREVO_PARTNER_LIST_ID;
  delete process.env.BREVO_LIST_ID;
});

afterEach(() => {
  global.fetch = originalFetch;
  console.log = originalLog;
  console.error = originalError;
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe('decideInboundItem', () => {
  it('qualifies a Brevo-shaped message and lowercases the sender', () => {
    const decision = decideInboundItem({
      From: { Name: 'Antoine Lefeuvre', Address: 'Antoine@Mailclark.ai' },
      To: [{ Name: 'Kalyani', Address: 'partner@reply.kalyanima.in' }],
      ReplyTo: null,
      Subject: 'How the Kalyani Sharing System Works',
      SpamScore: 3.3,
      Headers: {
        Received: ['from a', 'from b'],
        From: 'Antoine Lefeuvre <antoine@mailclark.ai>',
        Subject: 'How the Kalyani Sharing System Works',
      },
      RawTextBody: 'hello there',
    });
    assert.deepEqual(decision, {
      action: 'qualify',
      email: 'antoine@mailclark.ai',
      firstName: 'Antoine',
    });
  });

  it('qualifies generic subjects including info, info request, and an empty subject', () => {
    for (const subject of ['info', 'info request', '', '   ', 'Hello']) {
      const decision = decideInboundItem(item({ Subject: subject }));
      assert.equal(decision.action, 'qualify', JSON.stringify(subject));
      assert.equal(decision.email, 'ada@example.com', JSON.stringify(subject));
    }
    const missing = decideInboundItem(item({ Subject: undefined }));
    assert.equal(missing.action, 'qualify');
    assert.equal(missing.email, 'ada@example.com');
  });

  it('strips repeated Fwd and Fw prefixes and surrounding whitespace', () => {
    for (const subject of [
      `  Fwd:   ${PHRASE}`,
      `FWD: fw: ${PHRASE}`,
      `Fw:${PHRASE}`,
      `Fwd: Fwd: Fw: ${PHRASE}`,
      `fw : ${PHRASE}`,
    ]) {
      const decision = decideInboundItem(item({ Subject: subject }));
      assert.equal(decision.action, 'qualify', subject);
    }
  });

  it('skips a subject that starts with a reply prefix even when the phrase is present', () => {
    for (const subject of [
      `Re: ${PHRASE}`,
      `RE: ${PHRASE}`,
      `  re :   ${PHRASE}`,
      `Aw: ${PHRASE}`,
      `AW: ${PHRASE}`,
      `Sv: ${PHRASE}`,
      `Re[2]: ${PHRASE}`,
      `Re: Fwd: ${PHRASE}`,
      `Fwd: Re: ${PHRASE}`,
      `FWD: re: ${PHRASE}`,
    ]) {
      const decision = decideInboundItem(item({ Subject: subject }));
      assert.equal(decision.reason, 'subject', subject);
      assert.equal(decision.action, 'skip', subject);
    }
  });

  it('does not skip a generic or empty subject; a missing sender is skipped later', () => {
    assert.equal(
      decideInboundItem(item({ Subject: 'How the Kalyani System Works' })).action,
      'qualify',
    );
    assert.equal(
      decideInboundItem(item({ Subject: 'Hello', RawTextBody: PHRASE })).action,
      'qualify',
    );
    assert.deepEqual(decideInboundItem(null), { action: 'skip', reason: 'sender' });
    assert.deepEqual(decideInboundItem({ Subject: 12 }), { action: 'skip', reason: 'sender' });
  });

  it('keeps the threshold at 5 and skips scores at or above it', () => {
    assert.equal(SPAM_SCORE_THRESHOLD, 5);
    assert.equal(
      decideInboundItem(item({ Spam: { Score: SPAM_SCORE_THRESHOLD } })).reason,
      'spam',
    );
    assert.equal(
      decideInboundItem(item({ Spam: { Score: SPAM_SCORE_THRESHOLD - 0.01 } })).action,
      'qualify',
    );
    assert.equal(decideInboundItem(item({ Spam: { Score: '6.5' } })).reason, 'spam');
    assert.equal(decideInboundItem(item({ Spam: { Score: 9 }, SpamScore: 0 })).reason, 'spam');
    assert.equal(decideInboundItem(item({ Spam: { Score: 1 }, SpamScore: 9 })).action, 'qualify');
    const { Spam: _spam, ...withoutSpam } = item();
    assert.equal(decideInboundItem(withoutSpam).action, 'qualify');
    assert.equal(decideInboundItem(item({ Spam: undefined, SpamScore: 3.3 })).action, 'qualify');
    assert.equal(decideInboundItem(item({ Spam: undefined, SpamScore: 'high' })).action, 'qualify');
  });

  it('skips daemon, role, and own-domain senders', () => {
    const blocked = [
      'mailer-daemon@example.com',
      'MAILER-DAEMON@example.com',
      'mailer-daemon+foo@example.com',
      'postmaster@example.com',
      'Postmaster@example.com',
      'no-reply@news.example.com',
      'noreply@example.com',
      'DoNotReply@example.com',
      'bounce@example.com',
      'bounces@example.com',
      'info@kalyanima.in',
      'partner@reply.kalyanima.in',
      'staff@mail.kalyanima.in',
      'person@zhcfoundry.com',
      'alerts@mail.zhcfoundry.com',
      'person@gozhc.com',
      'person@sub.gozhc.com',
    ];
    for (const address of blocked) {
      const decision = decideInboundItem(item({
        From: { Name: 'Ada', Address: address },
      }));
      assert.equal(decision.reason, 'sender', address);
      assert.equal(decision.email, address.toLowerCase());
    }
  });

  it('does not treat a lookalike domain or the recipient as the sender', () => {
    const decision = decideInboundItem(item({
      From: { Name: 'Ada', Address: 'friend@notkalyanima.in' },
      To: [{ Address: 'partner@reply.kalyanima.in' }, { Address: 'info@kalyanima.in' }],
    }));
    assert.equal(decision.action, 'qualify');
    assert.equal(decision.email, 'friend@notkalyanima.in');
  });

  it('uses a valid Reply-To and otherwise falls back to From', () => {
    const reply = decideInboundItem(item({
      From: { Name: 'Ada Lovelace', Address: 'ada@example.com' },
      ReplyTo: { Name: 'Other', Address: '  Reply@Other.com ' },
    }));
    assert.equal(reply.email, 'reply@other.com');
    assert.equal(reply.firstName, 'Ada');

    const wrapped = decideInboundItem(item({
      ReplyTo: { Address: 'Ada <ADA@Example.com>' },
    }));
    assert.equal(wrapped.email, 'ada@example.com');

    const fallback = decideInboundItem(item({
      From: { Name: 'Ada', Address: 'ada@example.com' },
      ReplyTo: { Address: 'not-an-email' },
    }));
    assert.equal(fallback.email, 'ada@example.com');

    assert.equal(
      decideInboundItem(item({
        From: { Name: 'Ada', Address: 'ada@example.com' },
        ReplyTo: { Address: 'noreply@other.com' },
      })).reason,
      'sender',
    );
    assert.equal(
      decideInboundItem(item({ From: { Name: 'Ada', Address: 'not-an-email' }, ReplyTo: null })).reason,
      'sender',
    );
  });

  it('title-cases the first word and omits a first name that is not letters', () => {
    assert.equal(decideInboundItem(item({ From: { Name: '  mary ann smith ', Address: 'ada@example.com' } })).firstName, 'Mary');
    assert.equal(decideInboundItem(item({ From: { Name: 'MARY', Address: 'ada@example.com' } })).firstName, 'Mary');
    assert.equal(decideInboundItem(item({ From: { Name: 'mary-jo ann', Address: 'ada@example.com' } })).firstName, 'Mary-Jo');
    assert.equal(decideInboundItem(item({ From: { Name: "o'neil jones", Address: 'ada@example.com' } })).firstName, "O'Neil");
    assert.equal(decideInboundItem(item({ From: { Name: 'o\u2019neil jones', Address: 'ada@example.com' } })).firstName, 'O\u2019Neil');
    assert.equal(decideInboundItem(item({ From: { Name: '\u00e9lodie marie', Address: 'ada@example.com' } })).firstName, '\u00c9lodie');

    for (const name of ['', '   ', '123 Smith', 'M4ry Ann', 'Dr. Smith', 'Mary!', '--']) {
      const decision = decideInboundItem(item({ From: { Name: name, Address: 'ada@example.com' } }));
      assert.equal(decision.action, 'qualify', name);
      assert.equal(Object.hasOwn(decision, 'firstName'), false, name);
    }
  });

  it('skips autoresponder headers and still accepts Auto-Submitted no', () => {
    assert.equal(decideInboundItem(item({ Headers: { 'Auto-Submitted': 'no' } })).action, 'qualify');
    assert.equal(decideInboundItem(item({ Headers: { 'AUTO-SUBMITTED': 'No' } })).action, 'qualify');
    for (const value of ['auto-replied', 'auto-generated', '']) {
      assert.equal(
        decideInboundItem(item({ Headers: { 'Auto-Submitted': value } })).reason,
        'autoresponder',
        value || '(empty)',
      );
    }
    for (const value of ['bulk', 'junk', 'list', 'Bulk', '  JUNK ']) {
      assert.equal(
        decideInboundItem(item({ Headers: { Precedence: value } })).reason,
        'autoresponder',
        value,
      );
    }
    assert.equal(decideInboundItem(item({ Headers: { Precedence: 'normal' } })).action, 'qualify');
    for (const name of ['X-Autoreply', 'X-Autorespond', 'X-Auto-Reply', 'X-Auto-Respond']) {
      assert.equal(
        decideInboundItem(item({ Headers: { [name]: 'yes' } })).reason,
        'autoresponder',
        name,
      );
    }
    assert.equal(
      decideInboundItem(item({
        Headers: { 'Auto-Submitted': 'no', 'X-Autoreply': 'yes' },
      })).reason,
      'autoresponder',
    );
    assert.equal(
      decideInboundItem(item({
        Headers: { 'Auto-Submitted': 'no', Precedence: 'bulk' },
      })).reason,
      'autoresponder',
    );
    assert.equal(
      decideInboundItem(item({ Headers: { 'X-Auto-Response-Suppress': 'All' } })).action,
      'qualify',
    );
    assert.equal(
      decideInboundItem(item({
        Headers: ['Auto-Submitted: auto-replied', 'Received: from somewhere'],
      })).reason,
      'autoresponder',
    );
  });

  it('does not log the message while deciding', () => {
    logs.length = 0;
    decideInboundItem(item());
    assert.equal(logs.length, 0);
  });
});

describe('shouldRateLimit', () => {
  const now = Date.parse('2026-06-01T12:00:00.000Z');

  it('uses a 24 hour window', () => {
    assert.equal(RATE_LIMIT_MS, 24 * 60 * 60 * 1000);
  });

  it('skips a contact already on the list when modifiedAt is inside the window', () => {
    assert.equal(shouldRateLimit({
      listIds: [6],
      modifiedAt: new Date(now - RATE_LIMIT_MS + 1).toISOString(),
    }, 6, now), true);
    assert.equal(shouldRateLimit({
      listIds: ['6'],
      modifiedAt: '2026-06-01T13:30:00.000+02:00',
    }, 6, now), true);
    assert.equal(shouldRateLimit({
      listIds: [6],
      modifiedAt: new Date(now + 60 * 1000).toISOString(),
    }, 6, now), true);
  });

  it('allows a contact once the window has passed, or when they are not on the list', () => {
    assert.equal(shouldRateLimit({
      listIds: [6],
      modifiedAt: new Date(now - RATE_LIMIT_MS).toISOString(),
    }, 6, now), false);
    assert.equal(shouldRateLimit({
      listIds: [6],
      modifiedAt: '2026-05-30T12:00:00.000Z',
    }, 6, now), false);
    assert.equal(shouldRateLimit({
      listIds: [5, 9],
      modifiedAt: new Date(now - 60 * 1000).toISOString(),
    }, 6, now), false);
    assert.equal(shouldRateLimit({
      listIds: [6],
    }, 6, now), false);
    assert.equal(shouldRateLimit({
      listIds: [6],
      modifiedAt: new Date(now - 60 * 1000).toISOString(),
    }, 8, now), false);
    assert.equal(shouldRateLimit(null, 6, now), false);
  });
});

describe('POST /api/inbound', () => {
  it('rejects non-POST requests without calling Brevo', async () => {
    const calls = installFetch(() => ({ status: 500, json: {} }));
    const res = mockRes();
    await handler({ method: 'GET', query: { key: SECRET }, body: { items: [item()] } }, res);
    assert.equal(res.statusCode, 405);
    assert.deepEqual(res.body, { error: 'Method not allowed' });
    assert.equal(calls.length, 0);
    assertNoPayloadLeak();
  });

  it('returns 401 when the key is missing, wrong, or the secret is unset', async () => {
    const calls = installFetch(() => ({ status: 500, json: {} }));
    const missing = mockRes();
    await handler(post({ items: [item()] }, { key: '' }), missing);
    assert.equal(missing.statusCode, 401);
    assert.deepEqual(missing.body, { error: 'Unauthorized' });

    const wrong = mockRes();
    await handler({ method: 'POST', query: { key: 'UNIQUE_WRONG_KEY' }, body: { items: [item()] } }, wrong);
    assert.equal(wrong.statusCode, 401);

    delete process.env.INBOUND_WEBHOOK_SECRET;
    const unset = mockRes();
    await handler(post({ items: [item()] }), unset);
    assert.equal(unset.statusCode, 401);
    assert.equal(calls.length, 0);
    assert.equal(loggedText().includes('UNIQUE_WRONG_KEY'), false);
    assert.equal(loggedText().includes(SECRET), false);
    assertNoPayloadLeak();
  });

  it('accepts the key from the request URL when query is absent', async () => {
    const calls = installFetch(() => ({ status: 201, json: nestedResult('ada@example.com') }));
    calls.length = 0;
    const res = mockRes();
    await handler({
      method: 'POST',
      url: `/api/inbound?key=${encodeURIComponent(SECRET)}`,
      body: { items: [] },
    }, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, counts(0, 0));
    assert.equal(calls.length, 0);
  });

  it('returns an empty summary for a payload that is not an items batch', async () => {
    const calls = installFetch(() => ({ status: 500, json: {} }));
    const res = mockRes();
    await handler(post('not-json'), res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, counts(0, 0));
    assert.equal(calls.length, 0);
    assert.match(loggedText(), /invalid_payload/);
  });

  it('parses a JSON string body and adds a new contact to list 6', async () => {
    const email = 'ada@example.com';
    const calls = installFetch((call) => {
      if (call.method === 'GET') return { status: 404, json: { message: 'Contact does not exist' } };
      if (pathname(call) === '/v3/contacts') return { status: 201, json: { id: 7 } };
      if (call.url.includes('/contacts/add')) return { status: 201, json: nestedResult(email) };
      return null;
    });
    const res = mockRes();
    await handler(post(JSON.stringify({ items: [item()] })), res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, counts(1, 1));
    assert.deepEqual(calls.map(callSummary), [
      'GET /v3/contacts/ada%40example.com?identifierType=email_id',
      'POST /v3/contacts',
      'POST /v3/contacts/lists/6/contacts/add',
    ]);
    assert.equal(calls[0].headers['api-key'], FAKE_KEY);
    assert.equal(calls[0].url.includes(FAKE_KEY), false);
    assert.equal(calls[0].url.includes(SECRET), false);
    assert.deepEqual(calls[1].body, {
      email,
      attributes: { FIRSTNAME: 'Ada' },
      updateEnabled: true,
    });
    assert.equal(Object.hasOwn(calls[1].body, 'listIds'), false);
    assert.deepEqual(calls[2].body, { emails: [email] });
    assert.equal(calls.some((call) => call.url.includes('/lists/5') || call.url.includes('/remove')), false);
    assert.match(loggedText(), /"action":"add"/);
    assert.match(loggedText(), /"email":"ada@example.com"/);
    assertNoPayloadLeak();
  });

  it('omits FIRSTNAME when the first word is not letters', async () => {
    const calls = installFetch((call) => {
      if (call.method === 'GET') return { status: 404, json: { message: 'Contact does not exist' } };
      if (pathname(call) === '/v3/contacts') return { status: 201, json: { id: 7 } };
      if (call.url.includes('/contacts/add')) return { status: 201, json: nestedResult('ada@example.com') };
      return null;
    });
    const res = mockRes();
    await handler(post({
      items: [item({ From: { Name: 'Dr. Ada Lovelace', Address: 'Ada@Example.com' } })],
    }), res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(calls[1].body, {
      email: 'ada@example.com',
      updateEnabled: true,
    });
    assert.equal(Object.hasOwn(calls[1].body, 'attributes'), false);
  });

  it('uses Reply-To, counts every item, and does not stop after a skip', async () => {
    const email = 'reply@other.com';
    const calls = installFetch((call) => {
      if (call.method === 'GET') return { status: 404, json: { message: 'Contact does not exist' } };
      if (pathname(call) === '/v3/contacts') return { status: 201, json: { id: 7 } };
      if (call.url.includes('/contacts/add')) return { status: 201, json: nestedResult(email) };
      return null;
    });
    const res = mockRes();
    await handler(post({
      items: [
        null,
        item({ Subject: 'Re: Something else' }),
        item({ Spam: { Score: 5 } }),
        item({ From: { Name: 'Mail', Address: 'mailer-daemon@example.com' } }),
        item({ Headers: { 'X-Autoreply': 'yes' } }),
        item({
          From: { Name: 'mary-jo ann', Address: 'ignored@example.com' },
          ReplyTo: { Address: 'Reply@Other.com' },
        }),
      ],
    }), res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, counts(6, 1, {
      subject: 1,
      spam: 1,
      sender: 2,
      autoresponder: 1,
    }));
    assert.deepEqual(calls[1].body, {
      email,
      attributes: { FIRSTNAME: 'Mary-Jo' },
      updateEnabled: true,
    });
    assert.equal(calls.some((call) => String(call.url).includes('/lists/5')), false);
    assert.equal(calls.some((call) => call.body && call.body.listIds), false);
    assertNoPayloadLeak();
  });

  it('removes and re-adds someone already on list 6 once the window has passed', async () => {
    const email = 'return@example.com';
    const calls = installFetch((call) => {
      if (call.method === 'GET') {
        return {
          status: 200,
          json: contact(email, {
            listIds: [5, 6],
            modifiedAt: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
          }),
        };
      }
      if (pathname(call) === '/v3/contacts') return { status: 204, json: {}, throwJson: true };
      if (call.url.includes('/contacts/remove')) return { status: 201, json: nestedResult(email.toUpperCase()) };
      if (call.url.includes('/contacts/add')) return { status: 201, json: { success: [email], failure: [] } };
      return null;
    });
    const res = mockRes();
    await handler(post({
      items: [item({ From: { Name: 'Rae Stone', Address: email } })],
    }), res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, counts(1, 1));
    assert.deepEqual(calls.map(callSummary), [
      'GET /v3/contacts/return%40example.com?identifierType=email_id',
      'POST /v3/contacts',
      'POST /v3/contacts/lists/6/contacts/remove',
      'POST /v3/contacts/lists/6/contacts/add',
    ]);
    assert.deepEqual(calls[2].body, { emails: [email] });
    assert.equal(calls[2].body.all, undefined);
    assert.deepEqual(calls[3].body, { emails: [email] });
    assert.equal(calls.some((call) => call.url.includes('/lists/5')), false);
  });

  it('skips a contact already on the partner list who was modified within 24 hours', async () => {
    const email = 'recent@example.com';
    const calls = installFetch((call) => {
      if (call.method === 'GET') {
        return {
          status: 200,
          json: contact(email, {
            listIds: [6],
            modifiedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
          }),
        };
      }
      return null;
    });
    const res = mockRes();
    await handler(post({ items: [item({ From: { Name: 'Rae', Address: email } })] }), res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, counts(1, 0, { rate_limited: 1 }));
    assert.deepEqual(calls.map(callSummary), [
      'GET /v3/contacts/recent%40example.com?identifierType=email_id',
    ]);
    assert.match(loggedText(), /rate_limited/);
    assertNoPayloadLeak();
  });

  it('adds an existing contact who is not on the partner list without removing them', async () => {
    const email = 'other@example.com';
    const calls = installFetch((call) => {
      if (call.method === 'GET') {
        return {
          status: 200,
          json: contact(email, {
            listIds: [5],
            modifiedAt: new Date(Date.now() - 60 * 1000).toISOString(),
          }),
        };
      }
      if (pathname(call) === '/v3/contacts') return { status: 204, json: {} };
      if (call.url.includes('/contacts/add')) return { status: 201, json: nestedResult(email) };
      return null;
    });
    process.env.BREVO_LIST_ID = '5';
    const res = mockRes();
    await handler(post({ items: [item({ From: { Name: 'Otto', Address: email } })] }), res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(calls.map(callSummary), [
      'GET /v3/contacts/other%40example.com?identifierType=email_id',
      'POST /v3/contacts',
      'POST /v3/contacts/lists/6/contacts/add',
    ]);
    assert.equal(calls.some((call) => call.url.includes('/remove') || call.url.includes('/lists/5')), false);
    assert.equal(Object.hasOwn(calls[1].body, 'listIds'), false);
  });

  it('re-adds a listed contact when modifiedAt is missing', async () => {
    const email = 'stale@example.com';
    const calls = installFetch((call) => {
      if (call.method === 'GET') return { status: 200, json: contact(email, { listIds: [6] }) };
      if (pathname(call) === '/v3/contacts') return { status: 204, json: {} };
      if (call.url.includes('/contacts/remove')) return { status: 201, json: nestedResult(email) };
      if (call.url.includes('/contacts/add')) return { status: 201, json: nestedResult(email) };
      return null;
    });
    const res = mockRes();
    await handler(post({ items: [item({ From: { Name: 'Stu', Address: email } })] }), res);
    assert.equal(res.statusCode, 200);
    assert.equal(calls.map(callSummary).includes('POST /v3/contacts/lists/6/contacts/remove'), true);
    assert.equal(calls.map(callSummary).includes('POST /v3/contacts/lists/6/contacts/add'), true);
  });

  it('uses BREVO_PARTNER_LIST_ID for the rate limit and the list writes', async () => {
    process.env.BREVO_PARTNER_LIST_ID = '8';
    const email = 'list8@example.com';
    const calls = installFetch((call) => {
      if (call.method === 'GET') {
        return {
          status: 200,
          json: contact(email, {
            listIds: [6],
            modifiedAt: new Date(Date.now() - 60 * 1000).toISOString(),
          }),
        };
      }
      if (pathname(call) === '/v3/contacts') return { status: 204, json: {} };
      if (call.url.includes('/contacts/add')) return { status: 201, json: nestedResult(email) };
      return null;
    });
    const res = mockRes();
    await handler(post({ items: [item({ From: { Name: 'Ada', Address: email } })] }), res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, counts(1, 1));
    assert.equal(calls.some((call) => call.url.includes('/lists/6') || call.url.includes('/lists/5')), false);
    assert.equal(calls.map(callSummary).at(-1), 'POST /v3/contacts/lists/8/contacts/add');
  });

  it('rate-limits against the configured partner list', async () => {
    process.env.BREVO_PARTNER_LIST_ID = '8';
    const calls = installFetch((call) => {
      if (call.method === 'GET') {
        return {
          status: 200,
          json: contact('list8@example.com', {
            listIds: [8],
            modifiedAt: new Date(Date.now() - 60 * 1000).toISOString(),
          }),
        };
      }
      return null;
    });
    const res = mockRes();
    await handler(post({
      items: [item({ From: { Name: 'Ada', Address: 'list8@example.com' } })],
    }), res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, counts(1, 0, { rate_limited: 1 }));
    assert.equal(calls.length, 1);
  });

  it('refuses list 5 and an invalid list id without calling Brevo', async () => {
    const calls = installFetch(() => ({ status: 500, json: {} }));
    process.env.BREVO_PARTNER_LIST_ID = '5';
    const banned = mockRes();
    await handler(post({ items: [item()] }), banned);
    assert.equal(banned.statusCode, 500);
    assert.deepEqual(banned.body, { error: 'Server error connecting to email service.' });

    process.env.BREVO_PARTNER_LIST_ID = 'nope';
    const invalid = mockRes();
    await handler(post({ items: [item()] }), invalid);
    assert.equal(invalid.statusCode, 500);
    assert.equal(calls.length, 0);
    assertNoPayloadLeak();
  });

  it('returns 500 when Brevo fails and does not continue the batch', async () => {
    const calls = installFetch((call) => {
      if (call.method === 'GET' && call.url.includes('one%40')) return { status: 401, json: { message: 'unauthorized' } };
      return null;
    });
    const res = mockRes();
    await handler(post({
      items: [
        item({ From: { Name: 'One', Address: 'one@example.com' } }),
        item({ From: { Name: 'Two', Address: 'two@example.com' } }),
      ],
    }), res);
    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.body, { error: 'Server error connecting to email service.' });
    assert.equal(calls.length, 1);
    assert.match(errors.join('\n'), /"status":401/);
    assert.match(errors.join('\n'), /one@example.com/);
    assertNoPayloadLeak();
  });

  it('returns 500 when the email service cannot be reached', async () => {
    global.fetch = async () => {
      throw new Error('network down');
    };
    const res = mockRes();
    await handler(post({ items: [item()] }), res);
    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.body, { error: 'Server error connecting to email service.' });
    assert.equal(loggedText().includes('network down'), false);
    assertNoPayloadLeak();
  });

  it('does not re-add when removal fails or Brevo reports the removal in the failure list', async () => {
    const email = 'return@example.com';
    const httpFail = installFetch((call) => {
      if (call.method === 'GET') {
        return {
          status: 200,
          json: contact(email, { listIds: [6], modifiedAt: '2020-01-01T00:00:00.000Z' }),
        };
      }
      if (pathname(call) === '/v3/contacts') return { status: 204, json: {} };
      if (call.url.includes('/remove')) return { status: 404, json: { message: 'List ID not found' } };
      return null;
    });
    const failed = mockRes();
    await handler(post({ items: [item({ From: { Name: 'Rae', Address: email } })] }), failed);
    assert.equal(failed.statusCode, 500);
    assert.equal(httpFail.some((call) => call.url.includes('/add')), false);

    const unconfirmed = installFetch((call) => {
      if (call.method === 'GET') {
        return {
          status: 200,
          json: contact(email, { listIds: [6], modifiedAt: '2020-01-01T00:00:00.000Z' }),
        };
      }
      if (pathname(call) === '/v3/contacts') return { status: 204, json: {} };
      if (call.url.includes('/remove')) return { status: 201, json: nestedResult(email, { failure: true }) };
      return null;
    });
    const rejected = mockRes();
    await handler(post({ items: [item({ From: { Name: 'Rae', Address: email } })] }), rejected);
    assert.equal(rejected.statusCode, 500);
    assert.equal(unconfirmed.some((call) => call.url.includes('/add')), false);
    assert.match(loggedText(), /"status":502/);
    assertNoPayloadLeak();
  });
});
