(function() {
  const UNLOCK_KEY = "km_partner_unlocked";
  const VERIFIED_ID_KEY = "km_verified_member_id";
  // IDs that already triggered the leads@ notification from this browser.
  // Log Out deliberately does NOT clear this key.
  const REPORTED_IDS_KEY = "km_partner_reported_ids";
  const GATE_COPY = {
    title: "Partner sign-in",
    subtitle: "Enter your dōTERRA Member ID and the email you used with dōTERRA.",
    button: "Enter",
    note: "Your details are only used to check you are a partner.",
    placeholder: "e.g. 1234567"
  };
  const overlay = document.getElementById("partnerGateOverlay");
  const content = document.getElementById("protectedPortalContent");
  const form = document.getElementById("partnerGateForm");
  if (!overlay || !content || !form) return;
  const idInput = document.getElementById("gateMemberId");
  const emailInput = document.getElementById("gateEmail");
  const errorEl = document.getElementById("partnerGateError");
  const submit = form.querySelector("button[type='submit']");

  const titleEl = document.getElementById("partnerGateTitle");
  const subEl = form.querySelector(".gate-sub");
  const noteEl = form.querySelector(".gate-note");
  if (titleEl) titleEl.textContent = GATE_COPY.title;
  if (subEl) subEl.textContent = GATE_COPY.subtitle;
  if (noteEl) noteEl.textContent = GATE_COPY.note;
  if (idInput) idInput.placeholder = GATE_COPY.placeholder;
  if (submit) submit.textContent = GATE_COPY.button;

  const DUMMY_IDS = new Set([
    "12345","123456","1234567","12345678","54321","654321","7654321","87654321"
  ]);

  function showError(message) {
    errorEl.textContent = message;
    errorEl.hidden = !message;
  }

  function applyVerifiedMemberId(mid) {
    if (!mid) return;
    const portalIdInput = document.getElementById("memberId");
    if (portalIdInput) {
      portalIdInput.value = mid;
      portalIdInput.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }

  function clearPortalMemberId() {
    const portalIdInput = document.getElementById("memberId");
    if (!portalIdInput) return;
    portalIdInput.value = "";
    portalIdInput.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function unlock(mid, options) {
    const clearId = options && options.clearId;
    try {
      localStorage.setItem(UNLOCK_KEY, "1");
      if (mid) localStorage.setItem(VERIFIED_ID_KEY, mid);
      else if (clearId) localStorage.removeItem(VERIFIED_ID_KEY);
    } catch (e) {}
    if (clearId) clearPortalMemberId();
    overlay.hidden = true;
    content.hidden = false;
    showError("");
    if (mid) {
      setTimeout(function() { applyVerifiedMemberId(mid); }, 0);
    } else if (!clearId) {
      let savedId = "";
      try { savedId = localStorage.getItem(VERIFIED_ID_KEY) || ""; } catch (e) { savedId = ""; }
      if (savedId) setTimeout(function() { applyVerifiedMemberId(savedId); }, 0);
    }
    document.dispatchEvent(new CustomEvent("km-partner-unlocked"));
  }

  try {
    if (localStorage.getItem(UNLOCK_KEY) === "1") unlock("");
  } catch (e) {}

  function readReportedIds() {
    try {
      const list = JSON.parse(localStorage.getItem(REPORTED_IDS_KEY) || "[]");
      return Array.isArray(list) ? list.map(String) : [];
    } catch (e) { return []; }
  }

  function wasReported(mid) {
    return !!mid && readReportedIds().indexOf(String(mid)) !== -1;
  }

  function rememberReported(mid) {
    if (!mid) return;
    try {
      const list = readReportedIds();
      if (list.indexOf(String(mid)) === -1) {
        list.push(String(mid));
        localStorage.setItem(REPORTED_IDS_KEY, JSON.stringify(list));
      }
    } catch (e) {}
  }

  form.addEventListener("submit", async function(event) {
    event.preventDefault();
    showError("");

    const rawId = idInput.value.trim();
    const email = emailInput.value.trim();
    const isCodeAttempt = /^[A-Za-z]/.test(rawId);

    if (!isCodeAttempt) {
      if (!/^[0-9]{5,9}$/.test(rawId) || /^(\d)\1+$/.test(rawId) || DUMMY_IDS.has(rawId)) {
        showError("Verification failed: Please enter a valid 5–9 digit dōTERRA Wellness Advocate ID.");
        idInput.focus();
        return;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        showError("Verification failed: Please enter the exact email address on file with dōTERRA.");
        emailInput.focus();
        return;
      }
    }

    const alreadyReported = !isCodeAttempt && wasReported(rawId);

    let sponsorRef = "";
    try { sponsorRef = localStorage.getItem("km_ref") || ""; } catch (e) {}

    submit.disabled = true;
    const origText = submit.textContent;
    submit.textContent = "Checking...";

    try {
      const response = await fetch("/api/partner-auth", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          memberId: rawId,
          passcode: rawId,
          email: email,
          sponsorRef: sponsorRef,
          alreadyReported: alreadyReported
        }),
      });
      const data = await response.json().catch(function() { return {}; });
      if (response.ok && data.ok === true) {
        const confirmedId = data.memberId || (!isCodeAttempt ? rawId : "");
        idInput.value = "";
        emailInput.value = "";
        if (confirmedId) rememberReported(confirmedId);
        unlock(confirmedId, { clearId: !confirmedId });
        return;
      }
      showError(data.error || "Unable to verify Member ID against active advocate records.");
    } catch (e) {
      showError("Could not reach the verification server. Please try again.");
    } finally {
      submit.disabled = false;
      submit.textContent = origText;
    }
  });
})();
