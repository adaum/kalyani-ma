(function () {
  var REF_KEY = 'kalyani_ref';
  var SRC_KEY = 'kalyani_src';
  var REF_RE = /^[A-Za-z0-9_-]{1,40}$/;
  var SRC_RE = /^[a-z0-9_-]{1,40}$/;

  function getStored(key) {
    try { return localStorage.getItem(key) || ''; }
    catch (e) { return ''; }
  }

  try {
    var params = new URLSearchParams(window.location.search);
    var urlRef = (params.get('ref') || params.get('r') || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (urlRef && REF_RE.test(urlRef)) {
      localStorage.setItem(REF_KEY, urlRef);
    }

    var urlSrc = (params.get('utm_source') || '').trim().toLowerCase();
    if (urlSrc && SRC_RE.test(urlSrc)) {
      localStorage.setItem(SRC_KEY, urlSrc);
    }

    if (params.has('ref') || params.has('r') || params.has('utm_source')) {
      params.delete('ref');
      params.delete('r');
      params.delete('utm_source');
      var cleanSearch = params.toString();
      var cleanUrl = window.location.pathname + (cleanSearch ? '?' + cleanSearch : '') + window.location.hash;
      window.history.replaceState({}, document.title, cleanUrl);
    }
  } catch (e) {}

  window.kalyaniAttribution = {
    ref: function (fallback) { return getStored(REF_KEY) || fallback || ''; },
    src: function () { return getStored(SRC_KEY); }
  };
})();
