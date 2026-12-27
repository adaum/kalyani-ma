const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const handler = require('../api/a');
const { encodeRef } = require('../api/_lib/ref-code');

function mockRes() {
  return {
    headers: {},
    statusCode: 0,
    ended: false,
    setHeader(name, value) {
      this.headers[name] = value;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    end() {
      this.ended = true;
      return this;
    },
  };
}

function call(query = {}, url = '/api/a') {
  const req = { query, url };
  const res = mockRes();
  handler(req, res);
  return res;
}

describe('GET /a/:code', () => {
  it('rewrites the public short path onto the serverless handler', () => {
    const vercel = JSON.parse(fs.readFileSync(path.join(__dirname, '../vercel.json'), 'utf8'));
    const short = (vercel.rewrites || []).find((rule) => rule.source === '/a/:code');
    assert.ok(short);
    assert.equal(short.destination, '/api/a?code=:code');
  });

  it('redirects a valid code to the same ?ref= attribution URL the site already captures', () => {
    const code = encodeRef('43434');
    const res = call({ code });
    assert.equal(res.statusCode, 302);
    assert.equal(res.headers.Location, 'https://www.kalyanima.in/?ref=43434');
    assert.equal(res.headers['Cache-Control'], 'no-store, max-age=0');
    assert.equal(res.ended, true);
  });

  it('accepts the code from the rewritten request URL when query is absent', () => {
    const code = encodeRef('44405');
    const res = call({}, `/a/${code}`);
    assert.equal(res.statusCode, 302);
    assert.equal(res.headers.Location, 'https://www.kalyanima.in/?ref=44405');
  });

  it('round-trips alphanumeric partner IDs through the short link', () => {
    const code = encodeRef('abc_DEF-9');
    const res = call({ code });
    assert.equal(res.statusCode, 302);
    assert.equal(res.headers.Location, 'https://www.kalyanima.in/?ref=abc_DEF-9');
  });

  it('falls back to the homepage when the code is missing or cannot be decoded', () => {
    for (const query of [{}, { code: '' }, { code: 'nope' }, { code: '!!!!' }, { code: 'zzzzzzzz' }]) {
      const res = call(query);
      assert.equal(res.statusCode, 302);
      assert.equal(res.headers.Location, 'https://www.kalyanima.in/');
    }
  });
});
