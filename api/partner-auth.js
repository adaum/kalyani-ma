const crypto = require('crypto');

const DUMMY_IDS = new Set([
  '00000','11111','22222','33333','44444','55555','66666','77777','88888','99999',
  '000000','111111','222222','333333','444444','555555','666666','777777','888888','999999',
  '0000000','1111111','2222222','3333333','4444444','5555555','6666666','7777777','8888888','9999999',
  '00000000','11111111','22222222','33333333','44444444','55555555','66666666','77777777','88888888','99999999',
  '12345','123456','1234567','12345678','54321','654321','7654321','87654321'
]);

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function passcodeMatches(provided, expected) {
  if (!provided || !expected) return false;
  const a = crypto.createHash('sha256').update(String(provided), 'utf8').digest();
  const b = crypto.createHash('sha256').update(String(expected), 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

function isValidMemberId(id) {
  if (!/^[0-9]{5,9}$/.test(id)) return false;
  if (/^(\d)\1+$/.test(id)) return false;
  if (DUMMY_IDS.has(id)) return false;
  return true;
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 160;
}

function isValidJoinDate(dateStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const d = new Date(dateStr + 'T00:00:00Z');
  if (Number.isNaN(d.getTime())) return false;
  const min = new Date('2008-04-25T00:00:00Z');
  const max = new Date();
  max.setUTCDate(max.getUTCDate() + 1);
  return d >= min && d <= max;
}

async function sendAuditEmail({ memberId, email, joinDate, sponsorRef }) {
  const apiKey = process.env.BREVO_API_KEY;
  if (!apiKey) return;
  const toEmail = process.env.NOTIFY_TO || 'leads@kalyanima.in';
  const htmlContent = [
    '<h3>New Partner Operations Portal Verification</h3>',
    '<p><strong>dōTERRA Member ID:</strong> ' + memberId + '</p>',
    '<p><strong>Enrollment Email:</strong> ' + email + '</p>',
    '<p><strong>Join Date:</strong> ' + joinDate + '</p>',
    '<p><strong>Referring Sponsor ID:</strong> ' + (sponsorRef || 'Direct / None') + '</p>',
    '<p><strong>Verified At (UTC):</strong> ' + new Date().toISOString() + '</p>'
  ].join('');
  try {
    await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'accept': 'application/json',
        'content-type': 'application/json',
        'api-key': apiKey
      },
      body: JSON.stringify({
        sender: { name: 'Kalyani Ma Audit', email: 'info@kalyanima.in' },
        to: [{ email: toEmail }],
        subject: 'Partner Verification: ID #' + memberId + ' (' + email + ')',
        htmlContent
      })
    });
  } catch (_) {}
}

async function POST(request) {
  let data = {};
  try {
    data = await request.json();
  } catch (_) {
    return json(400, { ok: false, error: 'Invalid verification request.' });
  }

  const rawId = String(data.memberId || data.passcode || '').trim();
  const expectedPasscode = String(process.env.PARTNER_PASSCODE || '').trim();

  if (expectedPasscode && passcodeMatches(rawId, expectedPasscode)) {
    return json(200, { ok: true, bypass: true, memberId: '' });
  }

  const email = String(data.email || '').trim().toLowerCase();
  const joinDate = String(data.joinDate || '').trim();
  const sponsorRef = String(data.sponsorRef || '').replace(/[^0-9]/g, '').slice(0, 10);

  if (!isValidMemberId(rawId)) {
    return json(401, {
      ok: false,
      error: 'Verification failed: Please enter a valid 5–9 digit dōTERRA Wellness Advocate ID.'
    });
  }
  if (!isValidEmail(email)) {
    return json(401, {
      ok: false,
      error: 'Verification failed: Please enter the exact email address on file with dōTERRA.'
    });
  }
  if (!isValidJoinDate(joinDate)) {
    return json(401, {
      ok: false,
      error: 'Verification failed: Please enter a valid dōTERRA enrollment date.'
    });
  }

  await sendAuditEmail({ memberId: rawId, email, joinDate, sponsorRef });
  return json(200, { ok: true, memberId: rawId });
}

function methodNotAllowed() {
  return json(405, { ok: false, error: 'Method not allowed.' });
}

module.exports = {
  GET: methodNotAllowed,
  POST,
  PUT: methodNotAllowed,
  PATCH: methodNotAllowed,
  DELETE: methodNotAllowed,
  OPTIONS: methodNotAllowed,
  HEAD: methodNotAllowed,
};
