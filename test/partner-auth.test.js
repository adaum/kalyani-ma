const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const auth = require('../api/partner-auth');

const PASSCODE = 'test-passcode';
const saved = process.env.PARTNER_PASSCODE;

function post(passcode) {
  return auth.POST(new Request('https://kalyanima.in/api/partner-auth', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ passcode }),
  }));
}

beforeEach(() => {
  process.env.PARTNER_PASSCODE = PASSCODE;
});

afterEach(() => {
  if (saved === undefined) delete process.env.PARTNER_PASSCODE;
  else process.env.PARTNER_PASSCODE = saved;
});

describe('POST /api/partner-auth', () => {
  it('returns 200 when the passcode matches', async () => {
    const response = await post(PASSCODE);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
  });

  it('returns 401 when the passcode does not match', async () => {
    const response = await post('wrong-passcode');
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { ok: false, error: 'Incorrect partner passcode.' });
  });

  it('returns 401 when the body is not a passcode', async () => {
    const response = await auth.POST(new Request('https://kalyanima.in/api/partner-auth', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{',
    }));
    assert.equal(response.status, 401);
    assert.equal((await response.json()).ok, false);
  });

  it('returns 405 for other methods', async () => {
    const response = await auth.GET(new Request('https://kalyanima.in/api/partner-auth'));
    assert.equal(response.status, 405);
    assert.deepEqual(await response.json(), { ok: false, error: 'Method not allowed.' });
  });

  it('returns 500 when PARTNER_PASSCODE is unset', async () => {
    delete process.env.PARTNER_PASSCODE;
    const response = await post(PASSCODE);
    assert.equal(response.status, 500);
    const body = await response.json();
    assert.equal(body.ok, false);
    assert.equal(body.error.includes(PASSCODE), false);
  });
});

function partnerFacingText(html) {
  const withoutScripts = html.replace(/<script[\s\S]*?<\/script>/gi, '');
  const attrValues = [];
  const attrRe = /\s(?:placeholder|alt|aria-label|title|aria-describedby)="([^"]*)"/gi;
  let match;
  while ((match = attrRe.exec(withoutScripts))) attrValues.push(match[1]);
  const text = withoutScripts
    .replace(/\s(?:href|src|action)="[^"]*"/gi, '')
    .replace(/<[^>]+>/g, ' ');
  return (text + ' ' + attrValues.join(' ')).toLowerCase();
}

describe('partners page gate', () => {
  const pages = ['partners.html', 'how-you-earn.html'].map((name) =>
    fs.readFileSync(path.join(__dirname, '..', name), 'utf8')
  );
  const gate = fs.readFileSync(path.join(__dirname, '../js/partner-gate.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, '../css/partners.css'), 'utf8');

  it('hides the generator behind the overlay and does not embed a passcode', () => {
    for (const html of pages) {
      assert.match(html, /id="partnerGateOverlay"/);
      assert.match(html, /id="protectedPortalContent" hidden/);
      assert.match(html, /Partner sign-in/);
      assert.match(html, /Enter your d&#333;TERRA Member ID and the email you used with d&#333;TERRA\./);
      assert.match(html, /Your details are only used to check you are a partner\./);
      assert.match(html, /placeholder="e\.g\. 1234567"/);
      assert.match(html, />Enter<\/button>/);
      assert.doesNotMatch(html, /genealogy/);
      assert.doesNotMatch(html, /Keeper's Private Room/);
      assert.match(html, />KM</);
      assert.match(html, /src="\/js\/partner-gate\.js"/);
      assert.doesNotMatch(html, /name="username"|id="username"|for="username"/);
      assert.doesNotMatch(html, /passcode\s*[:=]\s*['"][^'"]+['"]/);
      assert.equal(html.includes(PASSCODE), false);
      assert.equal(partnerFacingText(html).includes('gozhc'), false);
    }
    assert.match(css, /#0B140E/);
    assert.match(css, /#CBB279/);
    assert.match(gate, /Partner sign-in/);
    assert.match(gate, /\/api\/partner-auth/);
    assert.match(gate, /km_partner_unlocked/);
    assert.match(gate, /km_verified_member_id/);
    assert.doesNotMatch(gate, /passcode\s*[:=]\s*['"][^'"]+['"]/);
    assert.equal(gate.includes(PASSCODE), false);
  });

  it('sends /tracking to the posts accordion', () => {
    const vercel = JSON.parse(fs.readFileSync(path.join(__dirname, '../vercel.json'), 'utf8'));
    const tracking = (vercel.redirects || []).find((rule) => rule.source === '/tracking');
    assert.ok(tracking);
    assert.equal(tracking.destination, '/partners#see-which-posts');
    assert.equal(tracking.permanent, false);
    assert.equal(fs.existsSync(path.join(__dirname, '../tracking.html')), false);
  });

  it('does not let middleware block /api/partner-auth', () => {
    const middlewarePath = path.join(__dirname, '../middleware.js');
    if (!fs.existsSync(middlewarePath)) return;
    const middleware = fs.readFileSync(middlewarePath, 'utf8');
    assert.doesNotMatch(middleware, /\/api\/partner-auth/);
  });

  it('leaves the homepage footer trigger pointing at the partner page', () => {
    const home = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
    assert.match(home, /id="kmPortalTrigger"/);
    assert.match(home, /window\.location\.href = "\/partners\.html"/);
  });
});
