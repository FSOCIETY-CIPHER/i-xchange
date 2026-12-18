/* ==========================================================================
   !Xchange shared behaviour. No dependencies, ~4 KB gzipped.
   Every effect is opt-in by data attribute, so pages stay declarative:
     data-animate=crypto  letters flicker through ₿ Ξ ₮ ₦ $ … then settle
     data-animate=words   words rise into place, staggered
     data-magnetic        button pulls toward the cursor (fine pointers only)
     data-confirm         tap → spinner → check
     data-reveal / .reveal  fade up when scrolled into view
     data-hscroll         section that scrolls sideways while you scroll down
     data-drag-canvas     canvas you can drag in any direction (with inertia)
   Performance rules followed here:
     - one rAF loop per effect, only while the effect is on screen
     - read layout once, write transforms only (no forced reflow in loops)
     - passive listeners; everything is skipped under prefers-reduced-motion
   ========================================================================== */
(function () {
  "use strict";

  // Single source of truth for the brand. Rename the product here.
  var BRAND = window.BRAND = {
    name: "!Xchange",       // display name
    plain: "iXchange",      // where "!" can't be used: domains, store listings, search
    short: "!X",
    tagline: "Crypto to naira, in a flash.",
    support: "support@ixchange.ng",
  };

  var reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var finePointer = window.matchMedia("(pointer: fine)").matches;

  var LOGO_SVG =
    '<svg class="logo-mark" viewBox="0 0 64 64" aria-hidden="true">' +
    '<defs><linearGradient id="ixg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3a5aff"/><stop offset="1" stop-color="#1f3de6"/></linearGradient></defs><path d="M0 19C0 4.5 4.5 0 19 0h26c14.5 0 19 4.5 19 19v26c0 14.5-4.5 19-19 19H19C4.5 64 0 59.5 0 45Z" fill="url(#ixg)"/><path class="bang-bar" d="M15.2 13.5h6.6a1.6 1.6 0 0 1 1.6 1.7l-1.3 21.4a2.3 2.3 0 0 1-4.6 0l-1.9-21.4a1.6 1.6 0 0 1 1.6-1.7Z" fill="#ff7a1a"/><circle class="bang-dot" cx="19.1" cy="47.2" r="4.1" fill="#ff7a1a"/><g class="x-mark" stroke="#fff" stroke-linecap="round" fill="none"><path d="M30.5 16.5 49.5 47.5" stroke-width="7.4"/><path d="M49.5 16.5 30.5 47.5" stroke-width="6.2"/></g>' +
    "</svg>";

  function mountLogos() {
    document.querySelectorAll("[data-logo]").forEach(function (el) {
      var withWord = el.getAttribute("data-logo") !== "mark";
      el.innerHTML = LOGO_SVG + (withWord ? '<span class="logo-word"><i class="bang">!</i><b>X</b>change</span>' : "");
    });
    document.querySelectorAll("[data-brand]").forEach(function (el) { el.textContent = BRAND.name; });
  }

  /* ---------- Preloader ----------
     Shows the blinking logo until the page is usable. Hidden at DOMContentLoaded
     + one frame (content is all inline, nothing else to wait for), and never
     longer than 1.8s even on a slow device, so it can't become the lag. */
  function preloader() {
    var el = document.querySelector(".preloader");
    if (!el) return;
    var started = performance.now();
    var hide = function () {
      var wait = Math.max(0, 450 - (performance.now() - started)); // avoid a flash
      setTimeout(function () {
        if (el.classList.contains("is-done")) return;
        el.classList.add("is-done"); document.documentElement.classList.add("ready");
        document.dispatchEvent(new Event("bx:ready"));
      }, wait);
    };
    requestAnimationFrame(function () { requestAnimationFrame(hide); });
    setTimeout(hide, 1800);
  }

  /* ---------- Word reveal ----------
     Each word rises out of a mask with a slight blur, staggered. Pure CSS
     animation once the words are wrapped: transform/opacity/filter only. */
  function splitWords(el) {
    if (el.dataset.split) return;
    var text = el.textContent.trim();
    el.setAttribute("aria-label", text);
    el.innerHTML = text.split(/\s+/).map(function (w, i) {
      return '<span class="w" aria-hidden="true"><span style="--i:' + i + '">' + w + "</span></span>";
    }).join(" ");
    el.dataset.split = "1";
  }
  function initReveal() {
    var els = [].slice.call(document.querySelectorAll("[data-animate=words]"));
    if (!els.length) return;
    els.forEach(splitWords);
    if (reduce) { els.forEach(function (el) { el.classList.add("play"); }); return; }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (!e.isIntersecting) return;
        io.unobserve(e.target);
        setTimeout(function () { e.target.classList.add("play"); }, +e.target.getAttribute("data-delay") || 0);
      });
    }, { threshold: .3 });
    // wait for the preloader to leave so the effect is actually seen
    var start = function () { els.forEach(function (el) { io.observe(el); }); };
    if (!document.querySelector(".preloader") || document.documentElement.classList.contains("ready")) start();
    else document.addEventListener("bx:ready", start, { once: true });
  }

  /* ---------- Crypto scramble (data-animate="crypto") ----------
     Each letter flickers through crypto and currency signs, then settles.
     Glyphs are drawn in an absolutely-positioned overlay on top of the real
     (transparent) letter, so the line never changes width or re-wraps. */
  var CRYPTO_GLYPHS = ["₿", "Ξ", "₮", "◎", "Ł", "Ð", "₳", "₦", "$", "€", "£", "¥", "₵", "₹", "₩", "฿", "₽", "¢"];
  function splitChars(el) {
    if (el.dataset.split) return;
    var text = el.textContent.trim();
    el.setAttribute("aria-label", text);
    el.innerHTML = text.split(/(\s+)/).map(function (part) {
      if (/^\s+$/.test(part)) return part;
      return '<span class="cw" aria-hidden="true">' + part.split("").map(function (ch) { return '<span class="c">' + ch + "</span>"; }).join("") + "</span>";
    }).join("");
    el.dataset.split = "1";
  }
  function cryptoScramble(el) {
    var cs = [].slice.call(el.querySelectorAll(".c"));
    if (reduce) return;
    var dur = +el.getAttribute("data-duration") || 1300, n = cs.length, start = null, lastSwap = 0;
    var settle = cs.map(function (_, i) { return (i / n) * 0.75 + Math.random() * 0.25; });
    cs.forEach(function (c, i) { c.classList.add("sc"); if (i % 2) c.classList.add("alt"); });
    function frame(t) {
      if (!start) start = t;
      var p = Math.min(1, (t - start) / dur), swap = t - lastSwap > 70; // glyphs change ~14×/s: readable, not noise
      if (swap) lastSwap = t;
      for (var i = 0; i < n; i++) {
        var c = cs[i];
        if (!c.classList.contains("sc")) continue;
        if (p >= settle[i]) { c.classList.remove("sc", "alt"); c.classList.add("done"); }
        else if (swap) c.setAttribute("data-g", CRYPTO_GLYPHS[(Math.random() * CRYPTO_GLYPHS.length) | 0]);
      }
      if (p < 1) requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }
  function initCrypto() {
    var els = [].slice.call(document.querySelectorAll("[data-animate=crypto]"));
    if (!els.length) return;
    els.forEach(splitChars);
    // hide letters straight away so nothing flashes before the effect starts
    if (!reduce) els.forEach(function (el) { el.querySelectorAll(".c").forEach(function (c, i) { c.classList.add("sc"); c.setAttribute("data-g", CRYPTO_GLYPHS[i % CRYPTO_GLYPHS.length]); }); });
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (!e.isIntersecting) return;
        io.unobserve(e.target);
        setTimeout(function () { cryptoScramble(e.target); }, +e.target.getAttribute("data-delay") || 0);
      });
    }, { threshold: .3 });
    var start = function () { els.forEach(function (el) { io.observe(el); }); };
    if (!document.querySelector(".preloader") || document.documentElement.classList.contains("ready")) start();
    else document.addEventListener("bx:ready", start, { once: true });
  }

  /* ---------- Magnetic buttons ----------
     One shared pointermove listener; rects are cached and refreshed on
     scroll/resize, so pointer moves never trigger layout. */
  function initMagnetic() {
    if (!finePointer || reduce) return;
    var items = [].slice.call(document.querySelectorAll("[data-magnetic]")).map(function (el) {
      if (!el.querySelector(".btn-label")) el.innerHTML = '<span class="btn-label">' + el.innerHTML + "</span>";
      el.classList.add("magnetic");
      return { el: el, label: el.querySelector(".btn-label"), rect: null, active: false, strength: +el.getAttribute("data-magnetic") || 0.35 };
    });
    if (!items.length) return;
    var dirty = true, mx = 0, my = 0, ticking = false;
    var markDirty = function () { dirty = true; };
    addEventListener("scroll", markDirty, { passive: true });
    addEventListener("resize", markDirty, { passive: true });
    function update() {
      ticking = false;
      if (dirty) { items.forEach(function (it) { it.rect = it.el.getBoundingClientRect(); }); dirty = false; }
      items.forEach(function (it) {
        var r = it.rect, pad = 60;
        var inside = mx > r.left - pad && mx < r.right + pad && my > r.top - pad && my < r.bottom + pad;
        if (inside) {
          var dx = mx - (r.left + r.width / 2), dy = my - (r.top + r.height / 2);
          it.el.style.transform = "translate3d(" + dx * it.strength + "px," + dy * it.strength + "px,0)";
          it.label.style.transform = "translate3d(" + dx * it.strength * .35 + "px," + dy * it.strength * .35 + "px,0)";
          it.active = true;
        } else if (it.active) {
          it.el.style.transform = ""; it.label.style.transform = ""; it.active = false;
        }
      });
    }
    addEventListener("pointermove", function (e) {
      mx = e.clientX; my = e.clientY;
      if (!ticking) { ticking = true; requestAnimationFrame(update); }
    }, { passive: true });
  }

  /* ---------- Tap → spinner → check ----------
     BX.confirm(button, promiseOrMs) → resolves after the check has shown. */
  var STATE_HTML =
    '<span class="state state-spin"><span class="spinner"></span></span>' +
    '<span class="state state-check"><svg class="check" width="24" height="24" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/></svg></span>';
  function prepButton(btn) {
    if (!btn.querySelector(".btn-label")) btn.innerHTML = '<span class="btn-label">' + btn.innerHTML + "</span>";
    if (!btn.querySelector(".state")) btn.insertAdjacentHTML("beforeend", STATE_HTML);
  }
  function confirm(btn, work) {
    prepButton(btn);
    btn.classList.remove("is-done");
    btn.classList.add("is-loading");
    var p = typeof work === "number" ? new Promise(function (r) { setTimeout(r, work); }) : Promise.resolve(work);
    return p.then(function (v) {
      btn.classList.remove("is-loading");
      btn.classList.add("is-done");
      if (navigator.vibrate && navigator.userActivation && navigator.userActivation.hasBeenActive) navigator.vibrate(12);
      return new Promise(function (r) { setTimeout(function () { r(v); }, 700); });
    });
  }
  function resetButton(btn) { btn.classList.remove("is-loading", "is-done"); }
  function initConfirm() {
    document.querySelectorAll("[data-confirm]").forEach(function (btn) {
      prepButton(btn);
      if (btn.hasAttribute("data-confirm-manual")) return; // page wires its own handler
      btn.addEventListener("click", function () {
        confirm(btn, +btn.getAttribute("data-confirm") || 1100).then(function () {
          setTimeout(function () { resetButton(btn); }, 1600);
        });
      });
    });
  }

  /* ---------- Reveal on scroll ---------- */
  function initScrollReveal() {
    var els = document.querySelectorAll(".reveal");
    if (reduce || !("IntersectionObserver" in window)) { els.forEach(function (e) { e.classList.add("in"); }); return; }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } });
    }, { rootMargin: "0px 0px -8% 0px" });
    els.forEach(function (el) { io.observe(el); });
  }

  /* ---------- Sideways-scrolling section ----------
     <section data-hscroll><div class="hs-sticky"><div class="hs-track">…
     The section is made tall enough to "spend" the track width as vertical
     scroll. The rAF loop runs only while the section is on screen. */
  function initHScroll() {
    document.querySelectorAll("[data-hscroll]").forEach(function (sec) {
      var track = sec.querySelector(".hs-track");
      var bar = sec.querySelector(".hs-progress i");
      if (!track) return;
      var dist = 0, running = false, last = -1;
      function measure() {
        dist = Math.max(0, track.scrollWidth - innerWidth + 48);
        sec.style.height = (innerHeight + dist) + "px";
      }
      function loop() {
        if (!running) return;
        // read the rect each frame (read-then-write, no thrash) so content-visibility
        // sections above can change height without making the offset stale
        var p = Math.min(1, Math.max(0, -sec.getBoundingClientRect().top / (dist || 1)));
        if (p !== last) {
          track.style.transform = "translate3d(" + (-p * dist).toFixed(1) + "px,0,0)";
          if (bar) bar.style.transform = "scaleX(" + p.toFixed(3) + ")";
          last = p;
        }
        requestAnimationFrame(loop);
      }
      if (matchMedia("(max-width: 720px)").matches || reduce) { sec.classList.add("hs-native"); return; } // phones: native swipe
      measure();
      addEventListener("resize", measure, { passive: true });
      addEventListener("load", measure);
      new IntersectionObserver(function (e) {
        running = e[0].isIntersecting;
        if (running) requestAnimationFrame(loop);
      }).observe(sec);
    });
  }

  /* ---------- Drag canvas ----------
     <div data-drag-canvas><div class="dc-world">…  Pan in any direction with
     mouse, touch or pen; release with momentum; clamped to the world edges. */
  function initDragCanvas() {
    document.querySelectorAll("[data-drag-canvas]").forEach(function (vp) {
      var world = vp.querySelector(".dc-world");
      if (!world) return;
      var x = 0, y = 0, vx = 0, vy = 0, dragging = false, lx = 0, ly = 0, lt = 0, raf = 0, minX = 0, minY = 0;
      function bounds() {
        minX = Math.min(0, vp.clientWidth - world.offsetWidth);
        minY = Math.min(0, vp.clientHeight - world.offsetHeight);
      }
      function clamp() { x = Math.max(minX, Math.min(0, x)); y = Math.max(minY, Math.min(0, y)); }
      function paint() { world.style.transform = "translate3d(" + x.toFixed(1) + "px," + y.toFixed(1) + "px,0)"; }
      function glide() {
        vx *= .94; vy *= .94; x += vx; y += vy; clamp(); paint();
        if (Math.abs(vx) + Math.abs(vy) > .2) raf = requestAnimationFrame(glide);
      }
      bounds();
      // start centred
      x = minX / 2; y = minY / 2; paint();
      addEventListener("resize", function () { bounds(); clamp(); paint(); }, { passive: true });
      vp.addEventListener("pointerdown", function (e) {
        if (e.target.closest("button, a, input")) return;
        dragging = true; cancelAnimationFrame(raf); vp.setPointerCapture(e.pointerId);
        lx = e.clientX; ly = e.clientY; lt = performance.now(); vx = vy = 0;
        vp.classList.add("is-dragging");
      });
      vp.addEventListener("pointermove", function (e) {
        if (!dragging) return;
        var now = performance.now(), dt = Math.max(1, now - lt);
        var dx = e.clientX - lx, dy = e.clientY - ly;
        x += dx; y += dy; clamp(); paint();
        vx = dx / dt * 16; vy = dy / dt * 16; lx = e.clientX; ly = e.clientY; lt = now;
      });
      var end = function () { if (!dragging) return; dragging = false; vp.classList.remove("is-dragging"); if (!reduce) raf = requestAnimationFrame(glide); };
      vp.addEventListener("pointerup", end);
      vp.addEventListener("pointercancel", end);
      vp.addEventListener("keydown", function (e) { // keyboard access
        var k = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] }[e.key];
        if (k) { e.preventDefault(); x += k[0]; y += k[1]; clamp(); paint(); }
      });
    });
  }

  /* ---------- Money formatting (shared by app + admin) ---------- */
  var ngn = new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", maximumFractionDigits: 0 });
  var usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });

  /* ---------- Tiered rate engine (same rules the backend will use) ----------
     Tiers are inclusive USD bands. Admin sets the NGN-per-USD rate per band.
     Bigger trades get better rates; the band is chosen by the USD value. */
  var DEFAULT_TIERS = [
    { id: "t1", min: 1, max: 100, label: "$1 – $100" },
    { id: "t2", min: 100.01, max: 1000, label: "$101 – $1k" },
    { id: "t3", min: 1000.01, max: 10000, label: "$1k – $10k" },
    { id: "t4", min: 10000.01, max: Infinity, label: "$10k +" },
  ];
  var DEFAULT_RATES = { // NGN per 1 USD-equivalent, set by admin
    USDT: { t1: 1322, t2: 1330, t3: 1336, t4: 1340 },
    USDC: { t1: 1318, t2: 1327, t3: 1333, t4: 1337 },
    BTC:  { t1: 1305, t2: 1316, t3: 1325, t4: 1331 },
    ETH:  { t1: 1302, t2: 1314, t3: 1323, t4: 1329 },
    SOL:  { t1: 1295, t2: 1308, t3: 1318, t4: 1324 },
    BNB:  { t1: 1297, t2: 1309, t3: 1319, t4: 1325 },
    TRX:  { t1: 1292, t2: 1305, t3: 1315, t4: 1321 },
  };
  function tierFor(usdValue, tiers) {
    tiers = tiers || DEFAULT_TIERS;
    for (var i = 0; i < tiers.length; i++) if (usdValue <= tiers[i].max) return tiers[i];
    return tiers[tiers.length - 1];
  }
  function quote(asset, usdValue, rates) {
    rates = rates || DEFAULT_RATES;
    var t = tierFor(usdValue), rate = rates[asset][t.id];
    return { tier: t, rate: rate, ngn: Math.floor(usdValue * rate) };
  }

  /* Live rates from the admin desk. Values are copied into DEFAULT_RATES in
     place, so every reference to BX.rates stays valid; pages listen for
     "bx:rates" to repaint. Falls back silently to the defaults offline. */
  function loadLiveRates() {
    if (/^\/admin/.test(location.pathname) || !window.fetch) return;
    fetch("/api/v1/public/rates", { credentials: "omit" }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      if (!d || !d.rates) return;
      Object.keys(d.rates).forEach(function (a) {
        var r = d.rates[a]; if (!r.t1 || !r.t4) return;
        DEFAULT_RATES[a] = DEFAULT_RATES[a] || {};
        ["t1", "t2", "t3", "t4"].forEach(function (t) { if (r[t]) DEFAULT_RATES[a][t] = r[t]; });
      });
      (d.assets || []).forEach(function (a) { if (a.paused && DEFAULT_RATES[a.code]) DEFAULT_RATES[a.code].paused = true; });
      document.dispatchEvent(new CustomEvent("bx:rates", { detail: d }));
    }).catch(function () {});
  }

  window.BX = {
    brand: BRAND, confirm: confirm, resetButton: resetButton, prepButton: prepButton,
    ngn: ngn, usd: usd, tiers: DEFAULT_TIERS, rates: DEFAULT_RATES, tierFor: tierFor, quote: quote,
    reduce: reduce, logoSVG: LOGO_SVG,
  };

  /* ---------- PWA: service worker + install prompt ---------- */
  var installEvt = null;
  function registerSW() {
    if (!("serviceWorker" in navigator) || location.protocol === "file:") return;
    if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) && location.port === "5173") return; // plain static preview
    addEventListener("load", function () { navigator.serviceWorker.register("/sw.js").catch(function () {}); });
    addEventListener("beforeinstallprompt", function (e) {
      e.preventDefault(); installEvt = e;
      document.querySelectorAll("[data-install]").forEach(function (b) { b.hidden = false; });
    });
    addEventListener("appinstalled", function () { installEvt = null; document.querySelectorAll("[data-install]").forEach(function (b) { b.hidden = true; }); });
    document.addEventListener("click", function (e) {
      var b = e.target.closest && e.target.closest("[data-install]");
      if (!b || !installEvt) return;
      installEvt.prompt(); installEvt.userChoice.finally(function () { installEvt = null; b.hidden = true; });
    });
  }

  function boot() {
    mountLogos();
    preloader();
    loadLiveRates();
    registerSW();
    initReveal();
    initCrypto();
    initMagnetic();
    initConfirm();
    initScrollReveal();
    initHScroll();
    initDragCanvas();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
