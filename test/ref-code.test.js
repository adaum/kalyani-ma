const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  encodeRef,
  decodeRef,
  isValidRef,
  coverUrlForRef,
} = require('../api/_lib/ref-code');

const SAMPLE_REFS = [
  '43434',
  '44405',
  '12345',
  '99999',
  '1',
  '12',
  'abc_DEF-9',
  'Partner_1',
  'a',
  'ref',
  'REF-12',
  'A'.repeat(40),
  'z9_-'.repeat(10),
];

describe('partner ref encoder/decoder', () => {
  it('round-trips every accepted ref format', () => {
    for (const ref of SAMPLE_REFS) {
      assert.equal(isValidRef(ref), true, ref);
      const code = encodeRef(ref);
      assert.match(code, /^[a-z0-9]+$/);
      assert.equal(decodeRef(code), ref);
      assert.equal(decodeRef(code.toUpperCase()), ref);
    }
  });

  it('is deterministic for the same partner ID', () => {
    assert.equal(encodeRef('43434'), encodeRef('43434'));
    assert.equal(encodeRef('44405'), encodeRef('44405'));
    assert.notEqual(encodeRef('43434'), encodeRef('44405'));
  });

  it('hides the raw ID and the substring ref from the short code', () => {
    for (const ref of SAMPLE_REFS) {
      const code = encodeRef(ref);
      assert.equal(code.includes(ref.toLowerCase()), false, `${ref} leaked into ${code}`);
      assert.equal(code.includes('ref'), false, `${code} contains ref`);
      assert.equal(/[A-Z]/.test(code), false);
    }
    const cover = coverUrlForRef('43434');
    assert.equal(cover.startsWith('https://www.kalyanima.in/a/'), true);
    assert.equal(cover.includes('?ref='), false);
    assert.equal(cover.includes('43434'), false);
  });

  it('rejects invalid refs and invalid codes', () => {
    assert.equal(encodeRef(''), '');
    assert.equal(encodeRef('!!!'), '');
    assert.equal(encodeRef('id with spaces'), '');
    assert.equal(encodeRef('a'.repeat(41)), '');
    assert.equal(decodeRef(''), '');
    assert.equal(decodeRef('!!!!'), '');
    assert.equal(decodeRef('abc'), '');
    assert.equal(decodeRef('not-a-code'), '');
    assert.equal(decodeRef('zzzzzzzz'), '');
    assert.equal(decodeRef(encodeRef('43434').slice(0, -1) + 'x') === '43434', false);
  });
});
