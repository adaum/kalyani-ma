(function() {
  const UNLOCK_KEY = "km_partner_unlocked";
  const VERIFIED_ID_KEY = "km_verified_member_id";
  const overlay = document.getElementById("partnerGateOverlay");
  const content = document.getElementById("protectedPortalContent");
  const form = document.getElementById("partnerGateForm");
  if (!overlay || !content || !form) return;
  const idInput = document.getElementById("gateMemberId");
  const emailInput = document.getElementById("gateEmail");
  const errorEl = document.getElementById("partnerGateError");
  const submit = form.querySelector("button[type='submit']");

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

  function unlock(mid) {
    try {
      localStorage.setItem(UNLOCK_KEY, "1");
      if (mid) localStorage.setItem(VERIFIED_ID_KEY, mid);
    } catch (e) {}
    overlay.hidden = true;
    content.hidden = false;
    showError("");
    const savedId = mid || (function() { try { return localStorage.getItem(VERIFIED_ID_KEY) || ""; } catch (e) { return ""; } })();
    if (savedId) {
      setTimeout(function() { applyVerifiedMemberId(savedId); }, 0);
    }
  }

  try {
    if (localStorage.getItem(UNLOCK_KEY) === "1") unlock("");
  } catch (e) {}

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

    let sponsorRef = "";
    try { sponsorRef = localStorage.getItem("km_ref") || ""; } catch (e) {}

    submit.disabled = true;
    const origText = submit.textContent;
    submit.textContent = "Verifying Advocate Record...";

    try {
      const response = await fetch("/api/partner-auth", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          memberId: rawId,
          passcode: rawId,
          email: email,
          sponsorRef: sponsorRef
        }),
      });
      const data = await response.json().catch(function() { return {}; });
      if (response.ok && data.ok === true) {
        const confirmedId = data.memberId || (!isCodeAttempt ? rawId : "");
        idInput.value = "";
        emailInput.value = "";
        unlock(confirmedId);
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
