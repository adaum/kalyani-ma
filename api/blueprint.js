const fs = require('fs');
const path = require('path');
const fontkit = require('@pdf-lib/fontkit');
const { PDFDocument, PDFName, PDFFont, PDFString, rgb } = require('pdf-lib');
const { encodeRef, isValidRef } = require('./_lib/ref-code');

const DEFAULT_REF = '44405';
const COVER_SITE_LABEL = 'kalyanima.in';
const COVER_SITE_ORIGIN = 'https://www.kalyanima.in';
const COVER_GOLD = rgb(0.796, 0.698, 0.475);
const COVER_FONT_SIZE = 8.5;
const COVER_TRACKING = 0.45;
// Letter page is 612×792. The KALYANI ARCHIVE emblem ends near y=73.8 and the
// inner gold border sits near y=29.6, so this baseline centers the label in
// the empty band between them.
const COVER_LABEL_BASELINE = 48.2;

function actionUri(action) {
  if (!action) return '';
  const uriObj = action.get(PDFName.of('URI'));
  if (!uriObj) return '';
  if (typeof uriObj.decodeText === 'function') return uriObj.decodeText();
  return String(uriObj).replace(/^\//, '');
}

function isWholesaleUrl(url) {
  return /referral\.doterra\.me/i.test(url) || /kalyanima\.in\/access/i.test(url);
}

function setWholesaleUri(pdfDoc, annot, targetUrl) {
  const uriString = PDFString.of(targetUrl);
  const action = annot.lookup(PDFName.of('A'));
  if (action) {
    action.set(PDFName.of('Type'), PDFName.of('Action'));
    action.set(PDFName.of('S'), PDFName.of('URI'));
    action.set(PDFName.of('URI'), uriString);
    return;
  }
  annot.set(
    PDFName.of('A'),
    pdfDoc.context.obj({
      Type: 'Action',
      S: 'URI',
      URI: uriString,
    }),
  );
}

function sanitizeRef(rawRef) {
  return String(rawRef).trim().replace(/[^a-zA-Z0-9_-]/g, '');
}

function coverSiteUrl(partnerRef) {
  if (!partnerRef || !isValidRef(partnerRef)) return COVER_SITE_ORIGIN;
  const code = encodeRef(partnerRef);
  if (!code) return COVER_SITE_ORIGIN;
  return `${COVER_SITE_ORIGIN}/a/${code}`;
}

function trackedTextWidth(font, text, size, tracking) {
  let width = 0;
  for (let i = 0; i < text.length; i++) {
    width += font.widthOfTextAtSize(text[i], size);
    if (i < text.length - 1) width += tracking;
  }
  return width;
}

function drawTrackedText(page, font, text, x, y, size, tracking, color) {
  let cursorX = x;
  for (const ch of text) {
    page.drawText(ch, { x: cursorX, y, size, font, color });
    cursorX += font.widthOfTextAtSize(ch, size) + tracking;
  }
}

function addUriLink(pdfDoc, page, rect, targetUrl) {
  const linkAnnot = pdfDoc.context.obj({
    Type: 'Annot',
    Subtype: 'Link',
    Rect: rect,
    Border: [0, 0, 0],
    A: pdfDoc.context.obj({
      Type: 'Action',
      S: 'URI',
      URI: PDFString.of(targetUrl),
    }),
  });
  const annots = page.node.Annots();
  if (annots) {
    annots.push(linkAnnot);
  } else {
    page.node.set(PDFName.of('Annots'), pdfDoc.context.obj([linkAnnot]));
  }
}

async function stampCoverSiteLink(pdfDoc, coverPage, partnerRef) {
  const fontPath = path.join(process.cwd(), 'assets', 'fonts', 'Inter-SemiBold.ttf');
  const font = await pdfDoc.embedFont(fs.readFileSync(fontPath), { subset: true });
  const { width } = coverPage.getSize();
  const textWidth = trackedTextWidth(font, COVER_SITE_LABEL, COVER_FONT_SIZE, COVER_TRACKING);
  const x = (width - textWidth) / 2;
  const y = COVER_LABEL_BASELINE;

  drawTrackedText(
    coverPage,
    font,
    COVER_SITE_LABEL,
    x,
    y,
    COVER_FONT_SIZE,
    COVER_TRACKING,
    COVER_GOLD,
  );

  const padX = 1.5;
  const padY = 1.25;
  addUriLink(
    pdfDoc,
    coverPage,
    [
      x - padX,
      y - COVER_FONT_SIZE * 0.22 - padY,
      x + textWidth + padX,
      y + COVER_FONT_SIZE * 0.78 + padY,
    ],
    coverSiteUrl(partnerRef),
  );
}

function stampWholesaleLink(pdfDoc, lastPage, targetUrl) {
  const annots = lastPage.node.Annots();
  if (annots) {
    let updated = 0;
    for (let i = 0; i < annots.size(); i++) {
      const annot = pdfDoc.context.lookup(annots.get(i));
      if (!annot) continue;
      const url = actionUri(annot.lookup(PDFName.of('A')));
      if (isWholesaleUrl(url)) {
        setWholesaleUri(pdfDoc, annot, targetUrl);
        updated += 1;
      }
    }
    if (updated > 0) return;
  }

  const { width } = lastPage.getSize();
  const linkAnnot = pdfDoc.context.obj({
    Type: 'Annot',
    Subtype: 'Link',
    Rect: [72, 322, width - 72, 360],
    Border: [0, 0, 0],
    A: pdfDoc.context.obj({
      Type: 'Action',
      S: 'URI',
      URI: PDFString.of(targetUrl),
    }),
  });
  if (annots) {
    annots.push(linkAnnot);
  } else {
    lastPage.node.set(PDFName.of('Annots'), pdfDoc.context.obj([linkAnnot]));
  }
}

module.exports = async function handler(req, res) {
  try {
    const rawRef = Array.isArray(req.query?.ref) ? req.query.ref[0] : (req.query?.ref || '');
    const partnerRef = sanitizeRef(rawRef);
    const cleanRef = partnerRef || DEFAULT_REF;

    const rawRegion = Array.isArray(req.query?.region) ? req.query.region[0] : (req.query?.region || '');
    const cleanRegion = String(rawRegion).trim().toLowerCase();
    const isIndia = cleanRegion === 'india' || cleanRegion === 'in';

    const targetUrl = isIndia
      ? `https://kalyanima.in/access?ref=${encodeURIComponent(cleanRef)}&region=India`
      : `https://referral.doterra.me/${encodeURIComponent(cleanRef)}`;

    const pdfPath = path.join(process.cwd(), 'assets', 'household-botanical-blueprint.pdf');
    const existingPdfBytes = fs.readFileSync(pdfPath);

    const pdfDoc = await PDFDocument.load(existingPdfBytes);
    pdfDoc.registerFontkit(fontkit);
    const pages = pdfDoc.getPages();
    const coverPage = pages[0];
    const lastPage = pages[pages.length - 1];

    await stampCoverSiteLink(pdfDoc, coverPage, partnerRef);
    const resources = lastPage.node.Resources();
    const fontDict = resources.lookup(PDFName.of('Font'));
    let inheritedFont = null;
    for (const [key, ref] of fontDict.entries()) {
      const fObj = pdfDoc.context.lookup(ref);
      const baseFont = fObj?.get(PDFName.of('BaseFont'))?.toString() || '';
      if (baseFont.includes('Inter')) {
        inheritedFont = PDFFont.of(ref, pdfDoc);
        break;
      }
    }

    stampWholesaleLink(pdfDoc, lastPage, targetUrl);

    const fontSize = 5.75;
    const tracking = 0.85;
    let cursorX = 55.0;
    for (const ch of 'DOC #:') {
      lastPage.drawText(ch, {
        x: cursorX,
        y: 40.5,
        size: fontSize,
        ...(inheritedFont ? { font: inheritedFont } : {}),
        color: rgb(0.361, 0.400, 0.369),
      });
      cursorX += (inheritedFont ? inheritedFont.widthOfTextAtSize(ch, fontSize) : 4.0) + tracking;
    }
    cursorX -= 0.8;
    for (const ch of `${cleanRef}`) {
      lastPage.drawText(ch, {
        x: cursorX,
        y: 40.5,
        size: fontSize,
        ...(inheritedFont ? { font: inheritedFont } : {}),
        color: rgb(0.361, 0.400, 0.369),
      });
      cursorX += (inheritedFont ? inheritedFont.widthOfTextAtSize(ch, fontSize) : 4.0) + tracking;
    }

    const pdfBytes = await pdfDoc.save();

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="Household-Botanical-Blueprint.pdf"');
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    return res.status(200).send(Buffer.from(pdfBytes));
  } catch (err) {
    console.error('PDF stamp error:', err);
    return res.status(500).json({ error: 'Unable to generate personalized Blueprint PDF.' });
  }
};
