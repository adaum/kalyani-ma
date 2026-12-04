const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { PDFDocument, PDFName } = require('pdf-lib');
const handler = require('../api/blueprint');

function mockRes() {
  return {
    headers: {},
    statusCode: 0,
    body: undefined,
    setHeader(name, value) {
      this.headers[name] = value;
    },
    status(code) {
      this.statusCode = code;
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

async function stamp(query = {}) {
  const req = { query };
  const res = mockRes();
  await handler(req, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['Content-Type'], 'application/pdf');
  assert.ok(Buffer.isBuffer(res.body) || res.body instanceof Uint8Array);
  return Buffer.from(res.body);
}

function uriFromAction(action) {
  if (!action) return { text: '', kind: 'none' };
  const uriObj = action.get(PDFName.of('URI'));
  if (!uriObj) return { text: '', kind: 'missing' };
  if (typeof uriObj.decodeText === 'function') {
    return { text: uriObj.decodeText(), kind: 'string' };
  }
  return { text: String(uriObj), kind: 'name' };
}

async function page16Links(pdfBytes) {
  const pdfDoc = await PDFDocument.load(pdfBytes);
  const pages = pdfDoc.getPages();
  assert.equal(pages.length, 16);
  const lastPage = pages[15];
  const annots = lastPage.node.Annots();
  assert.ok(annots, 'page 16 should have annotations');
  const links = [];
  for (let i = 0; i < annots.size(); i++) {
    const annot = pdfDoc.context.lookup(annots.get(i));
    const subtype = annot.lookup(PDFName.of('Subtype'))?.toString();
    const action = annot.lookup(PDFName.of('A'));
    const dest = annot.lookup(PDFName.of('Dest'));
    const uri = uriFromAction(action);
    links.push({
      subtype,
      dest: dest ? dest.toString() : null,
      uri: uri.text,
      uriKind: uri.kind,
    });
  }
  return links;
}

describe('GET /api/blueprint', () => {
  it('keeps a single correctly typed wholesale link and the mailto for the default ref', async () => {
    const links = await page16Links(await stamp({ ref: '44405', region: 'United States' }));
    const uris = links.filter((link) => link.uri);
    assert.deepEqual(
      uris.map((link) => link.uri).sort(),
      [
        'https://referral.doterra.me/44405',
        'mailto:info@kalyanima.in?subject=How%20the%20Kalyani%20Sharing%20System%20Works',
      ].sort(),
    );
    for (const link of uris) {
      assert.equal(link.uriKind, 'string');
      assert.equal(link.uri.startsWith('/https'), false);
    }
    assert.equal(uris.length, 2);
  });

  it('rewrites the existing wholesale annotation when a partner ref is supplied', async () => {
    const links = await page16Links(await stamp({ ref: '12345' }));
    const wholesale = links.filter((link) => /referral\.doterra\.me/.test(link.uri));
    const mailtos = links.filter((link) => link.uri.startsWith('mailto:'));
    assert.equal(wholesale.length, 1);
    assert.equal(wholesale[0].uri, 'https://referral.doterra.me/12345');
    assert.equal(wholesale[0].uriKind, 'string');
    assert.equal(mailtos.length, 1);
    assert.equal(
      mailtos[0].uri,
      'mailto:info@kalyanima.in?subject=How%20the%20Kalyani%20Sharing%20System%20Works',
    );
  });

  it('uses the India access URL for India region and does not leave a doterra annotation', async () => {
    const links = await page16Links(await stamp({ ref: '99999', region: 'India' }));
    const uris = links.map((link) => link.uri).filter(Boolean);
    assert.equal(uris.filter((uri) => /referral\.doterra\.me/.test(uri)).length, 0);
    assert.deepEqual(
      uris.filter((uri) => uri.startsWith('https://')).sort(),
      ['https://kalyanima.in/access?ref=99999&region=India'],
    );
  });

  it('defaults the ref to 44405 when it is missing', async () => {
    const links = await page16Links(await stamp({}));
    const wholesale = links.filter((link) => /referral\.doterra\.me/.test(link.uri));
    assert.equal(wholesale.length, 1);
    assert.equal(wholesale[0].uri, 'https://referral.doterra.me/44405');
  });
});
