/* Test-only preview. Does not touch attribution, WhatsApp, Brevo, or the email form. */
(function () {
  var PAGES = [
    {
      src: "/images/look-inside/01-cover.webp",
      alt: "Cover of The Household Botanical Blueprint, a dark green field formulary with a gold crest and the complete reference index.",
      caption: "The Household Botanical Blueprint"
    },
    {
      src: "/images/look-inside/02-village.webp",
      alt: "Blueprint page titled From the Village Kolhu to Modern Labels, a personal dispatch from Kalyani.",
      caption: "From the village kolhu to modern labels"
    },
    {
      src: "/images/look-inside/03-mineral-oil.webp",
      alt: "Blueprint page titled The 76.8% Mineral Oil Audit and Three Home Tests, with the back-label checklist.",
      caption: "The 76.8% mineral oil audit"
    },
    {
      src: "/images/look-inside/04-batch-codes.webp",
      alt: "Blueprint page titled Batch Codes, Expiration Stamps and GC/MS Chemistry, about checking the bottom of the glass.",
      caption: "Batch codes and expiration stamps"
    },
    {
      src: "/images/look-inside/05-carrier-oils.webp",
      alt: "Blueprint page titled Cold-Pressed Carrier Oils: Choosing the Right Base, with a carrier comparison table.",
      caption: "Cold-pressed carrier oils"
    }
  ];

  var END = PAGES.length;
  var HOLD_MS = 3600;
  var SLIDE_MS = 460;
  var EASE = "cubic-bezier(0.22, 0.61, 0.36, 1)";

  var stage = document.getElementById("lookStage");
  var dialog = document.getElementById("lookInsideDialog");
  var view = document.getElementById("lookStageView");
  var live = document.getElementById("lookLive");
  var toggle = document.getElementById("lookToggle");
  var toggleLabel = document.getElementById("lookToggleLabel");
  var closeBtn = document.getElementById("lookClose");
  var prevBtn = document.getElementById("lookPrev");
  var nextBtn = document.getElementById("lookNext");
  if (!stage || !dialog || !view || !toggle) return;

  var cards = Array.prototype.slice.call(stage.querySelectorAll(".look-card"));
  var order = cards.map(function (card) { return Number(card.dataset.page); });
  var reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  var userWantsPlay = !reduceMotion.matches;
  var deckInView = true;
  var shuffling = false;
  var animating = false;
  var viewerIndex = 0;
  var timer = 0;

  function reduced() {
    return reduceMotion.matches;
  }

  function syncToggle() {
    var playing = userWantsPlay;
    toggle.setAttribute("aria-pressed", playing ? "true" : "false");
    toggleLabel.textContent = playing ? "Pause" : "Play";
    var pauseIcon = toggle.querySelector(".look-icon-pause");
    var playIcon = toggle.querySelector(".look-icon-play");
    if (pauseIcon) pauseIcon.hidden = !playing;
    if (playIcon) playIcon.hidden = playing;
  }

  function applySlots() {
    order.forEach(function (page, slot) {
      var card = cards[page];
      card.style.setProperty("--slot", String(slot));
      card.dataset.slot = String(slot);
      card.tabIndex = slot === 0 ? 0 : -1;
    });
  }

  function finishShuffle(front, instant) {
    front.classList.add("no-motion");
    front.classList.remove("is-leaving");
    if (!instant) front.classList.add("is-rear");
    order.push(order.shift());
    applySlots();
    void front.offsetWidth;
    front.classList.remove("no-motion");
    if (instant) {
      shuffling = false;
      arm();
      return;
    }
    window.requestAnimationFrame(function () {
      front.classList.remove("is-rear");
      shuffling = false;
      arm();
    });
  }

  function shuffle() {
    if (shuffling || !order.length) return;
    shuffling = true;
    var front = cards[order[0]];
    if (reduced()) {
      finishShuffle(front, true);
      return;
    }
    front.classList.add("is-leaving");
    var settled = false;
    function done(event) {
      if (settled) return;
      if (event && (event.target !== front || event.propertyName !== "transform")) return;
      settled = true;
      front.removeEventListener("transitionend", done);
      finishShuffle(front);
    }
    front.addEventListener("transitionend", done);
    window.setTimeout(function () { done(); }, 900);
    order.slice(1).forEach(function (page, slot) {
      var card = cards[page];
      card.style.setProperty("--slot", String(slot));
      card.dataset.slot = String(slot);
    });
  }

  function shouldPlay() {
    return userWantsPlay && deckInView && !document.hidden && !dialog.open;
  }

  function arm() {
    window.clearTimeout(timer);
    if (!shouldPlay()) return;
    timer = window.setTimeout(shuffle, HOLD_MS);
  }

  function claimTitle(root) {
    var heading = root.querySelector("h1");
    if (!heading) return;
    var current = document.getElementById("lookInsideTitle");
    if (current && current !== heading) current.removeAttribute("id");
    heading.id = "lookInsideTitle";
  }

  function captionBlock(page, index) {
    var block = document.createElement("div");
    block.className = "look-caption-block";
    var heading = document.createElement("h1");
    heading.textContent = page.caption;
    var count = document.createElement("p");
    count.className = "look-count";
    count.textContent = (index + 1) + " of " + PAGES.length;
    var pinch = document.createElement("p");
    pinch.className = "look-pinch";
    pinch.textContent = "Pinch to read the type";
    block.appendChild(heading);
    block.appendChild(count);
    block.appendChild(pinch);
    return block;
  }

  function endBlock() {
    var panel = document.createElement("div");
    panel.className = "look-end";
    var heading = document.createElement("h1");
    heading.textContent = "The full blueprint is free";
    var copy = document.createElement("p");
    copy.textContent = "Sixteen pages. The dilution table, five-room household protocols, and the 10-second label check.";
    var link = document.createElement("a");
    link.className = "btn-blueprint";
    link.href = "#claim";
    link.textContent = "Get the full blueprint free";
    link.addEventListener("click", onGetBlueprint);
    panel.appendChild(heading);
    panel.appendChild(copy);
    panel.appendChild(link);
    return panel;
  }

  function bindZoom(zoom, img) {
    var pointers = new Map();
    var scale = 1;
    var tx = 0;
    var ty = 0;
    var startDist = 1;
    var startScale = 1;
    var panOrigin = null;
    var swipe = null;
    var usedPinch = false;

    function apply() {
      img.style.transform = (scale === 1 && tx === 0 && ty === 0)
        ? ""
        : "translate(" + tx + "px, " + ty + "px) scale(" + scale + ")";
    }

    function clampPan() {
      var rect = zoom.getBoundingClientRect();
      var maxX = Math.max(0, (rect.width * (scale - 1)) / 2);
      var maxY = Math.max(0, (rect.height * (scale - 1)) / 2);
      tx = Math.min(maxX, Math.max(-maxX, tx));
      ty = Math.min(maxY, Math.max(-maxY, ty));
    }

    zoom.addEventListener("pointerdown", function (event) {
      try { zoom.setPointerCapture(event.pointerId); } catch (err) {}
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.size === 1) {
        swipe = { x: event.clientX, y: event.clientY, t: performance.now() };
        panOrigin = { x: event.clientX, y: event.clientY, tx: tx, ty: ty };
        usedPinch = false;
      }
      if (pointers.size === 2) {
        usedPinch = true;
        swipe = null;
        var pts = Array.from(pointers.values());
        startDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
        startScale = scale;
      }
    });

    zoom.addEventListener("pointermove", function (event) {
      if (!pointers.has(event.pointerId)) return;
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.size >= 2) {
        var pts = Array.from(pointers.values());
        var dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
        scale = Math.min(4, Math.max(1, startScale * (dist / startDist)));
        if (scale === 1) {
          tx = 0;
          ty = 0;
        } else {
          clampPan();
        }
        apply();
        event.preventDefault();
      } else if (pointers.size === 1 && scale > 1.02 && panOrigin) {
        tx = panOrigin.tx + (event.clientX - panOrigin.x);
        ty = panOrigin.ty + (event.clientY - panOrigin.y);
        clampPan();
        apply();
        event.preventDefault();
      }
    }, { passive: false });

    function endPointer(event) {
      pointers.delete(event.pointerId);
      if (pointers.size === 1) {
        var remaining = Array.from(pointers.values())[0];
        panOrigin = { x: remaining.x, y: remaining.y, tx: tx, ty: ty };
      }
      if (pointers.size === 0) {
        if (scale < 1.06) {
          scale = 1;
          tx = 0;
          ty = 0;
          apply();
        }
        if (!usedPinch && scale === 1 && swipe) {
          var dx = event.clientX - swipe.x;
          var dy = event.clientY - swipe.y;
          var dt = performance.now() - swipe.t;
          if (dt < 700 && Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.15) {
            step(dx < 0 ? 1 : -1);
          }
        }
        swipe = null;
        usedPinch = false;
      }
    }

    zoom.addEventListener("pointerup", endPointer);
    zoom.addEventListener("pointercancel", endPointer);
  }

  function buildSlide(index) {
    var slide = document.createElement("div");
    slide.className = "look-slide";
    if (index >= END) {
      slide.appendChild(endBlock());
      return slide;
    }
    var page = PAGES[index];
    var zoom = document.createElement("div");
    zoom.className = "look-zoom";
    var img = document.createElement("img");
    img.src = page.src;
    img.alt = page.alt;
    img.width = 1592;
    img.height = 2060;
    img.draggable = false;
    img.decoding = "async";
    zoom.appendChild(img);
    slide.appendChild(zoom);
    slide.appendChild(captionBlock(page, index));
    bindZoom(zoom, img);
    return slide;
  }

  function syncArrows() {
    prevBtn.disabled = viewerIndex <= 0;
    nextBtn.disabled = viewerIndex >= END;
  }

  function announce(index) {
    if (!live) return;
    if (index >= END) {
      live.textContent = "The full blueprint is free.";
      return;
    }
    live.textContent = "Page " + (index + 1) + " of " + PAGES.length + ". " + PAGES[index].caption;
  }

  function show(index, direction) {
    if (animating) return;
    if (index < 0 || index > END) return;
    viewerIndex = index;
    syncArrows();
    announce(index);
    var incoming = buildSlide(index);
    claimTitle(incoming);
    var outgoing = view.querySelector(".look-slide");
    if (!outgoing || direction === 0 || reduced()) {
      view.replaceChildren(incoming);
      animating = false;
      return;
    }
    animating = true;
    var fromX = direction > 0 ? "104%" : "-104%";
    var toX = direction > 0 ? "-104%" : "104%";
    incoming.style.transform = "translateX(" + fromX + ")";
    view.appendChild(incoming);
    var options = { duration: SLIDE_MS, easing: EASE, fill: "forwards" };
    outgoing.animate(
      [{ transform: "translateX(0)" }, { transform: "translateX(" + toX + ")" }],
      options
    );
    var motion = incoming.animate(
      [{ transform: "translateX(" + fromX + ")" }, { transform: "translateX(0)" }],
      options
    );
    motion.onfinish = function () {
      outgoing.remove();
      incoming.style.transform = "";
      animating = false;
    };
  }

  function step(direction) {
    show(viewerIndex + direction, direction);
  }

  function openViewer(pageIndex) {
    show(pageIndex, 0);
    if (!dialog.open) dialog.showModal();
    arm();
  }

  function onGetBlueprint(event) {
    event.preventDefault();
    var claim = document.getElementById("claim");
    dialog.close();
    window.setTimeout(function () {
      if (window.location.hash !== "#claim") {
        history.pushState(null, "", "#claim");
      }
      if (claim) {
        claim.scrollIntoView({ behavior: reduced() ? "auto" : "smooth", block: "start" });
      }
    }, 0);
  }

  stage.addEventListener("click", function (event) {
    var card = event.target.closest(".look-card");
    if (!card) return;
    openViewer(Number(card.dataset.page));
  });

  toggle.addEventListener("click", function () {
    userWantsPlay = !userWantsPlay;
    syncToggle();
    arm();
  });

  closeBtn.addEventListener("click", function () {
    dialog.close();
  });
  prevBtn.addEventListener("click", function () { step(-1); });
  nextBtn.addEventListener("click", function () { step(1); });

  dialog.addEventListener("click", function (event) {
    if (event.target === dialog || event.target.classList.contains("look-shell") || event.target.classList.contains("look-frame")) {
      dialog.close();
    }
  });

  dialog.addEventListener("close", function () {
    animating = false;
    arm();
  });

  dialog.addEventListener("keydown", function (event) {
    if (event.key === "ArrowRight") {
      event.preventDefault();
      step(1);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      step(-1);
    }
  });

  dialog.addEventListener("wheel", function (event) {
    event.preventDefault();
  }, { passive: false });

  dialog.addEventListener("touchmove", function (event) {
    if (event.target.closest(".look-zoom")) return;
    event.preventDefault();
  }, { passive: false });

  document.addEventListener("visibilitychange", arm);
  if (typeof reduceMotion.addEventListener === "function") {
    reduceMotion.addEventListener("change", function () {
      if (reduced()) userWantsPlay = false;
      syncToggle();
      arm();
    });
  }

  if ("IntersectionObserver" in window) {
    deckInView = false;
    var observer = new IntersectionObserver(function (entries) {
      deckInView = entries.some(function (entry) { return entry.isIntersecting; });
      arm();
    }, { threshold: 0.35 });
    observer.observe(stage);
  }

  applySlots();
  syncToggle();
  arm();
})();
