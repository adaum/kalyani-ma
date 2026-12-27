const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { PDFDocument, PDFName } = require('pdf-lib');
const handler = require('../api/blueprint');
const { encodeRef, decodeRef } = require('../api/_lib/ref-code');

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

async function pageLinks(pdfBytes, pageIndex) {
  const pdfDoc = await PDFDocument.load(pdfBytes);
  const pages = pdfDoc.getPages();
  assert.equal(pages.length, 16);
  const page = pages[pageIndex];
  const annots = page.node.Annots();
  assert.ok(annots, `page ${pageIndex + 1} should have annotations`);
  const links = [];
  for (let i = 0; i < annots.size(); i++) {
    const annot = pdfDoc.context.lookup(annots.get(i));
    const subtype = annot.lookup(PDFName.of('Subtype'))?.toString();
    const action = annot.lookup(PDFName.of('A'));
    const dest = annot.lookup(PDFName.of('Dest'));
    const rect = annot.lookup(PDFName.of('Rect'));
    const uri = uriFromAction(action);
    links.push({
      subtype,
      dest: dest ? dest.toString() : null,
      uri: uri.text,
      uriKind: uri.kind,
      rect: rect ? rect.asArray().map((n) => n.asNumber()) : null,
    });
  }
  return links;
}

async function page16Links(pdfBytes) {
  return pageLinks(pdfBytes, 15);
}

async function page1Links(pdfBytes) {
  return pageLinks(pdfBytes, 0);
}

function coverSiteLink(links) {
  return links.filter((link) => (
    link.uri === 'https://www.kalyanima.in'
    || /^https:\/\/www\.kalyanima\.in\/a\/[a-z0-9]+$/.test(link.uri)
  ));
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

  it('stamps a clickable Page 1 kalyanima.in URI that carries a sanitized partner ref', async () => {
    const pdfBytes = await stamp({ ref: '43434' });
    const code = encodeRef('43434');
    const links = coverSiteLink(await page1Links(pdfBytes));
    assert.equal(links.length, 1);
    assert.equal(links[0].subtype, '/Link');
    assert.equal(links[0].uriKind, 'string');
    assert.equal(links[0].uri, `https://www.kalyanima.in/a/${code}`);
    assert.equal(links[0].uri.includes('?ref='), false);
    assert.equal(links[0].uri.includes('43434'), false);
    assert.equal(decodeRef(code), '43434');
    assert.equal(links[0].uri.startsWith('/https'), false);
    assert.ok(links[0].rect);
    const [x1, y1, x2, y2] = links[0].rect;
    assert.ok(x2 > x1);
    assert.ok(y2 > y1);
    assert.ok(Math.abs((x1 + x2) / 2 - 306) < 2, 'Page 1 site link should be horizontally centered');
    assert.ok(y1 > 29 && y2 < 74, 'Page 1 site link should sit between the emblem and the gold border');

    const page16 = await page16Links(pdfBytes);
    const wholesale = page16.filter((link) => /referral\.doterra\.me/.test(link.uri));
    const mailtos = page16.filter((link) => link.uri.startsWith('mailto:'));
    assert.equal(wholesale.length, 1);
    assert.equal(wholesale[0].uri, 'https://referral.doterra.me/43434');
    assert.equal(wholesale[0].uriKind, 'string');
    assert.equal(mailtos.length, 1);
    assert.equal(
      mailtos[0].uri,
      'mailto:info@kalyanima.in?subject=How%20the%20Kalyani%20Sharing%20System%20Works',
    );
  });

  it('stamps the bare Page 1 kalyanima.in URI when no ref is passed', async () => {
    const pdfBytes = await stamp({});
    const links = coverSiteLink(await page1Links(pdfBytes));
    assert.equal(links.length, 1);
    assert.equal(links[0].subtype, '/Link');
    assert.equal(links[0].uriKind, 'string');
    assert.equal(links[0].uri, 'https://www.kalyanima.in');
    assert.equal(links[0].uri.includes('?ref='), false);

    const page16 = await page16Links(pdfBytes);
    const wholesale = page16.filter((link) => /referral\.doterra\.me/.test(link.uri));
    assert.equal(wholesale.length, 1);
    assert.equal(wholesale[0].uri, 'https://referral.doterra.me/44405');
  });

  it('stamps the bare Page 1 kalyanima.in URI when the supplied ref is invalid', async () => {
    const links = coverSiteLink(await page1Links(await stamp({ ref: '!!!' })));
    assert.equal(links.length, 1);
    assert.equal(links[0].uriKind, 'string');
    assert.equal(links[0].uri, 'https://www.kalyanima.in');
  });
});
