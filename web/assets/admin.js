/* !Xchange admin console: a small hash-routed SPA over /api/v1.
   No framework: each view is an async function that renders into <main>.
   All server text goes through esc() before it touches innerHTML. */
(function () {
  "use strict";
  var root = document.getElementById("root");
  var me = null, counts = {}, timers = [], view = null;
  var LOGO = function () { return '<span class="logo">' + BX.logoSVG + '<span class="logo-word"><i class="bang">!</i><b>X</b>change</span></span>'; };

  /* ---------- helpers ---------- */
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function $(sel, el) { return (el || document).querySelector(sel); }
  function $$(sel, el) { return [].slice.call((el || document).querySelectorAll(sel)); }
  var ngn = function (n) { return "₦" + Math.round(Number(n) || 0).toLocaleString("en-NG"); };
  var usd = function (n) { return "$" + Number(n || 0).toLocaleString("en-US", { maximumFractionDigits: 2 }); };
  function ago(t) {
    if (!t) return "—";
    var s = Math.max(0, (Date.now() - new Date(t).getTime()) / 1000);
    if (s < 60) return Math.floor(s) + "s ago"; if (s < 3600) return Math.floor(s / 60) + "m ago";
    if (s < 86400) return Math.floor(s / 3600) + "h ago"; return new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  }
  function clock(t) { return t ? new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "—"; }
  function dur(sec) { if (sec == null || isNaN(sec)) return "—"; sec = Math.max(0, Math.round(sec)); return sec < 60 ? sec + "s" : Math.floor(sec / 60) + "m " + String(sec % 60).padStart(2, "0") + "s"; }
  function can(p) { return me && (me.perms.indexOf("*") >= 0 || me.perms.indexOf(p) >= 0); }

  function api(method, path, body) {
    return fetch("/api/v1" + path, {
      method: method, credentials: "same-origin",
      headers: Object.assign({ "x-ix": "1" }, body !== undefined ? { "content-type": "application/json" } : {}),
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (r.ok) return d;
        var e = new Error(d.message || d.error || ("Error " + r.status)); e.status = r.status; e.code = d.error; e.details = d.details;
        if (r.status === 401 && d.error === "unauthenticated" && me) { me = null; go("#/login"); }
        throw e;
      });
    });
  }
  var get = function (p) { return api("GET", p); };
  var postj = function (p, b) { return api("POST", p, b || {}); };

  var toastT;
  function toast(msg, bad) {
    var t = $("#toast"); t.textContent = msg; t.className = "toast on" + (bad ? " bad" : "");
    clearTimeout(toastT); toastT = setTimeout(function () { t.className = "toast" + (bad ? " bad" : ""); }, 3200);
  }
  /** Spinner → check on success; resets and shows the error on failure. */
  function busy(btn, work) {
    var p = work();
    return BX.confirm(btn, p).then(function (v) { setTimeout(function () { BX.resetButton(btn); }, 900); return v; },
      function (e) { BX.resetButton(btn); toast(e.message, true); throw e; });
  }

  /* ---------- overlays ---------- */
  function overlay(html, cls) {
    var scrim = document.createElement("div"); scrim.className = "scrim";
    var box = document.createElement("div"); box.className = cls; box.setAttribute("role", "dialog"); box.setAttribute("aria-modal", "true"); box.innerHTML = html;
    document.body.append(scrim, box);
    requestAnimationFrame(function () { scrim.classList.add("on"); box.classList.add("on"); });
    function close() { scrim.classList.remove("on"); box.classList.remove("on"); document.removeEventListener("keydown", onKey); setTimeout(function () { scrim.remove(); box.remove(); }, 350); }
    function onKey(e) { if (e.key === "Escape") close(); }
    scrim.onclick = close; document.addEventListener("keydown", onKey);
    $$("[data-close]", box).forEach(function (b) { b.onclick = close; });
    var f = box.querySelector("input,textarea,button.btn"); if (f) setTimeout(function () { f.focus(); }, 50);
    return { el: box, close: close };
  }
  function drawer(title, html) {
    return overlay('<header><h3>' + esc(title) + '</h3><button class="x" data-close aria-label="Close">×</button></header><div class="body">' + html + "</div>", "drawer");
  }
  /** Ask for a reason (or just confirm). Resolves with the text, or null if cancelled. */
  function ask(title, text, opts) {
    opts = opts || {};
    return new Promise(function (res) {
      var m = overlay('<h3>' + esc(title) + '</h3><p>' + esc(text) + '</p>' +
        (opts.reason === false ? "" : '<textarea class="input" placeholder="' + esc(opts.placeholder || "Reason (kept in the audit log)") + '"></textarea>') +
        '<div class="err"></div><div class="actions" style="justify-content:flex-end"><button class="btn btn-ghost btn-sm" data-close>Cancel</button><button class="btn btn-sm ' + (opts.danger ? "btn-accent" : "btn-primary") + '" data-ok>' + esc(opts.ok || "Confirm") + "</button></div>", "modal");
      var done = false;
      $("[data-ok]", m.el).onclick = function () {
        var ta = $("textarea", m.el), v = ta ? ta.value.trim() : "";
        if (ta && opts.reason !== "optional" && v.length < (opts.min || 3)) { $(".err", m.el).textContent = "Please give a reason."; return; }
        done = true; m.close(); res(ta ? v : true);
      };
      var oc = m.close; $$("[data-close]", m.el).forEach(function (b) { b.onclick = function () { oc(); if (!done) res(null); }; });
    });
  }

  /* ---------- routing ---------- */
  var NAV = [
    ["dashboard", "Dashboard", "dashboard.read", '<path d="M3 13h8V3H3zM13 21h8V11h-8zM3 21h8v-6H3zM13 3v6h8V3z"/>'],
    ["rates", "Rates", "rates.read", '<path d="M3 17l6-6 4 4 8-8M14 7h7v7"/>'],
    ["trades", "Trades", "trades.read", '<path d="M7 7h13l-4-4M17 17H4l4 4"/>'],
    ["payouts", "Payouts", "payouts.read", '<rect x="2" y="6" width="20" height="13" rx="2"/><path d="M2 10h20"/>', "approvals"],
    ["kyc", "KYC", "kyc.read", '<circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/>', "kyc"],
    ["customers", "Customers", "customers.read", '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>'],
    ["chats", "Chats", "chats.read", '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>', "chats"],
    ["alerts", "Alerts", "alerts.read", '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0"/>', "alerts"],
    ["audit", "Audit log", "audit.read", '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>'],
    ["settings", "Settings", "dashboard.read", '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'],
    ["admins", "Team", "*", '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 7a4 4 0 1 0 0 0.01M23 21v-2a4 4 0 0 0-3-3.87"/>'],
  ];
  function go(h) { if (location.hash === h) route(); else location.hash = h; }
  window.addEventListener("hashchange", route);

  function stopTimers() { timers.forEach(clearInterval); timers = []; }
  function every(ms, fn) { timers.push(setInterval(function () { if (!document.hidden) fn(); }, ms)); }

  function route() {
    stopTimers();
    var h = location.hash.replace(/^#\/?/, ""), parts = h.split("/"), name = parts[0] || "dashboard";
    if (name === "invite") return renderInvite(parts[1]);
    if (!me) return boot();
    if (name === "login" || name === "setup") return go("#/dashboard");
    var item = NAV.find(function (n) { return n[0] === name; });
    if (name !== "account" && (!item || !can(item[2]))) return go("#/" + firstAllowed());
    shell(name);
    var fn = VIEWS[name]; view = name;
    var main = $("main");
    main.innerHTML = '<div class="skeleton"></div>';
    fn(main, parts.slice(1)).catch(function (e) { if (view === name) main.innerHTML = '<div class="card notice"><h2>Could not load</h2><p class="muted">' + esc(e.message) + "</p></div>"; });
  }
  function firstAllowed() { var n = NAV.find(function (n) { return can(n[2]); }); return n ? n[0] : "account"; }

  function shell(active) {
    if (!$(".shell")) {
      root.innerHTML = '<div class="shell"><aside class="side" aria-label="Main"></aside><div><div class="mtop">' + LOGO() + '<button class="x" id="menuBtn" aria-label="Menu">☰</button></div><main id="main" tabindex="-1"></main></div></div>';
      $("#menuBtn").onclick = function () { $(".shell").classList.toggle("menu"); };
      refreshCounts(); every(15000, refreshCounts);
    }
    var side = $(".side");
    side.innerHTML = LOGO() + NAV.filter(function (n) { return can(n[2]); }).map(function (n) {
      var c = n[4] && counts[n[4]] ? '<span class="count">' + counts[n[4]] + "</span>" : "";
      return '<a href="#/' + n[0] + '" class="' + (n[0] === active ? "on" : "") + '"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + n[3] + "</svg>" + n[1] + c + "</a>";
    }).join("") +
      '<div class="me"><div><b>' + esc(me.name) + '</b><br><small>' + esc(me.roles.join(", ").replace(/_/g, " ")) + '</small></div><div class="row"><a href="#/account" class="btn btn-ghost btn-sm" style="flex:1;min-height:0">Account</a><button class="btn btn-ghost btn-sm" id="logout">Sign out</button></div></div>';
    $("#logout").onclick = function () { postj("/auth/logout").finally(function () { me = null; location.hash = "#/login"; root.innerHTML = ""; boot(); }); };
    $(".shell").classList.remove("menu");
  }
  function refreshCounts() {
    if (!can("dashboard.read")) return;
    get("/dashboard").then(function (d) { counts = d.counts; var a = $(".side a.on"); if (a) shell(a.getAttribute("href").slice(2)); }).catch(function () {});
  }
  function top(title, sub, actions) {
    return '<div class="top"><div><h1>' + esc(title) + "</h1>" + (sub ? "<p>" + sub + "</p>" : "") + '</div><div class="actions">' + (actions || "") + "</div></div>";
  }
  var STAGES = ["awaiting_deposit", "confirming", "screening", "credited", "paying", "paid"];
  var STAGE_LABEL = { awaiting_deposit: "Waiting for deposit", confirming: "Confirming on chain", screening: "Risk check", credited: "Credited to wallet", paying: "Paying to bank", paid: "Paid", held: "On hold", failed: "Failed" };
  function stagePill(s) {
    var cls = s === "paid" ? "ok" : s === "held" || s === "failed" ? "bad" : s === "credited" ? "accent" : "warn";
    return '<span class="pill ' + cls + '">' + esc(STAGE_LABEL[s] || s) + "</span>";
  }

  /* ---------- auth screens ---------- */
  function boot() {
    get("/auth/me").then(function (m) { me = m; route(); }).catch(function (e) {
      if (e.code === "database_not_configured") return renderNoDb();
      get("/auth/state").then(function (s) { s.needsSetup ? renderSetup(s) : renderLogin(); }).catch(function (e2) {
        e2.code === "database_not_configured" ? renderNoDb() : renderLogin();
      });
    });
  }
  function authCard(inner) { root.innerHTML = '<div class="auth"><form class="card" novalidate>' + LOGO() + inner + '<div class="err" role="alert"></div></form></div>'; return $(".auth form"); }
  function renderNoDb() {
    root.innerHTML = '<div class="auth"><div class="card">' + LOGO() + '<h1>Connect a database</h1><p>The admin API is deployed but has no database yet. Add a Postgres connection string as <code>DATABASE_URL</code> and a one-time <code>SETUP_TOKEN</code> in the Vercel project settings, then redeploy. The landing page and app keep working meanwhile.</p></div></div>';
  }
  function renderLogin(needTotp, saved) {
    var f = authCard('<div><h1>Admin sign in</h1><p>Rates desk, payouts, KYC and support.</p></div>' +
      '<div class="field"><label for="em">Work email</label><input class="input" id="em" type="email" autocomplete="username" required value="' + esc(saved ? saved.email : "") + '"></div>' +
      '<div class="field"><label for="pw">Password</label><input class="input" id="pw" type="password" autocomplete="current-password" required></div>' +
      (needTotp ? '<div class="field"><label for="tp">6-digit code from your authenticator</label><input class="input" id="tp" inputmode="numeric" autocomplete="one-time-code" maxlength="8" required></div>' : "") +
      '<button class="btn btn-primary" type="submit">Sign in</button>');
    if (saved) { $("#pw").value = saved.password; ($("#tp") || $("#pw")).focus(); }
    f.onsubmit = function (ev) {
      ev.preventDefault();
      var b = { email: $("#em").value, password: $("#pw").value }; if ($("#tp")) b.totp = $("#tp").value;
      var btn = $("button[type=submit]", f); $(".err", f).textContent = "";
      BX.confirm(btn, postj("/auth/login", b)).then(function () { history.replaceState(null, "", "#/dashboard"); boot(); }, function (e) {
        BX.resetButton(btn);
        if (e.code === "totp_required") return renderLogin(true, b);
        $(".err", f).textContent = e.message;
      });
    };
  }
  function renderSetup(s) {
    var f = authCard('<div><h1>Create the first admin</h1><p>' + (s.setupEnabled ? "Enter the setup token from your server settings. This only works once." : "Set <code>SETUP_TOKEN</code> in the server environment to enable first-time setup.") + "</p></div>" +
      '<div class="field"><label for="tk">Setup token</label><input class="input" id="tk" type="password" autocomplete="off" required></div>' +
      '<div class="field"><label for="nm">Your name</label><input class="input" id="nm" autocomplete="name" required></div>' +
      '<div class="field"><label for="em">Work email</label><input class="input" id="em" type="email" autocomplete="username" required></div>' +
      '<div class="field"><label for="pw">Password <span class="hint">(12+ characters, letters and numbers)</span></label><input class="input" id="pw" type="password" autocomplete="new-password" required minlength="12"></div>' +
      '<button class="btn btn-primary" type="submit"' + (s.setupEnabled ? "" : " disabled") + '>Create super admin</button>');
    f.onsubmit = function (ev) {
      ev.preventDefault();
      var btn = $("button[type=submit]", f); $(".err", f).textContent = "";
      BX.confirm(btn, postj("/auth/setup", { token: $("#tk").value, name: $("#nm").value, email: $("#em").value, password: $("#pw").value }))
        .then(function () { history.replaceState(null, "", "#/dashboard"); boot(); }, function (e) { BX.resetButton(btn); $(".err", f).textContent = e.message; });
    };
  }
  function renderInvite(token) {
    get("/auth/invite/" + encodeURIComponent(token)).then(function (inv) {
      var f = authCard('<div><h1>Join the desk</h1><p>' + esc(inv.name) + " · " + esc(inv.email) + "<br>Role: " + esc(inv.roles.join(", ")) + "</p></div>" +
        '<div class="field"><label for="pw">Choose a password <span class="hint">(12+ characters)</span></label><input class="input" id="pw" type="password" autocomplete="new-password" required minlength="12"></div>' +
        '<button class="btn btn-primary" type="submit">Create my account</button>');
      f.onsubmit = function (ev) {
        ev.preventDefault(); var btn = $("button[type=submit]", f);
        BX.confirm(btn, postj("/auth/accept-invite", { token: token, password: $("#pw").value })).then(function () { history.replaceState(null, "", "#/dashboard"); boot(); },
          function (e) { BX.resetButton(btn); $(".err", f).textContent = e.message; });
      };
    }, function (e) { authCard('<div><h1>Invite not valid</h1><p>' + esc(e.message) + '</p></div><a class="btn btn-ghost" href="#/login">Go to sign in</a>'); });
  }

  /* ---------- views ---------- */
  var VIEWS = {};

  VIEWS.dashboard = function (main) {
    return get("/dashboard").then(function (d) {
      if (view !== "dashboard") return;
      var sp = d.speed, slaC = d.sla.credit, slaP = d.sla.payout;
      main.innerHTML = top("Good " + (new Date().getHours() < 12 ? "morning" : new Date().getHours() < 17 ? "afternoon" : "evening") + ", " + esc(me.name.split(" ")[0]), "Live desk · refreshes every 5 seconds",
        (can("trades.ops") ? '<button class="btn btn-ghost btn-sm" id="demoTrade">Simulate a deposit</button>' : "") + '<a class="btn btn-primary btn-sm" href="#/rates">Set rates</a>') +
        '<div class="grid kpis">' +
        kpi("Deposit → credit (median)", dur(sp.credit50), "95th pct " + dur(sp.credit95) + " · target " + dur(slaC), sp.credit95 != null && sp.credit95 > slaC ? "bad" : "ok") +
        kpi("Credit → bank (median)", dur(sp.payout50), "95th pct " + dur(sp.payout95) + " · target " + dur(slaP), sp.payout95 != null && sp.payout95 > slaP ? "bad" : "ok") +
        kpi("Volume today", usd(d.today.usd), d.today.n + " trades · " + ngn(d.today.ngn)) +
        kpi("Payout float", ngn(d.float.ngn), "Alert below " + ngn(d.float.alertBelow), d.float.ngn < d.float.alertBelow ? "bad" : "") +
        "</div>" +
        '<div class="grid two" style="margin-top:16px"><section class="card panel"><div class="panel-h"><h2>Live trades</h2><a href="#/trades" class="btn btn-ghost btn-sm">All trades</a></div><div class="tbl-wrap" id="live"></div></section>' +
        '<section class="card panel"><div class="panel-h"><h2>Alerts</h2><span class="muted" style="font-size:13px">Also sent to Telegram</span></div><div class="stack" id="dashAlerts"></div></section></div>' +
        '<div class="grid kpis" style="margin-top:16px">' +
        kpiLink("KYC waiting", d.counts.kyc, "#/kyc") + kpiLink("Payouts to approve", d.counts.approvals, "#/payouts") + kpiLink("Chats waiting", d.counts.chats, "#/chats") + kpiLink("Open alerts", d.counts.alerts, "#/alerts") + "</div>";
      paintLive(d); paintAlerts($("#dashAlerts"), d.alerts.slice(0, 6), true);
      var demo = $("#demoTrade");
      if (demo) demo.onclick = function () { busy(demo, function () { return postj("/demo/trade"); }).then(function (t) { toast("Deposit " + t.ref + " is confirming"); refresh(); }); };
      function refresh() { get("/dashboard").then(function (n) { if (view === "dashboard") { d = n; paintLive(n); paintAlerts($("#dashAlerts"), n.alerts.slice(0, 6), true); } }).catch(function () {}); }
      every(5000, refresh); every(1000, function () { paintTimers(d); });
    });
  };
  function kpi(label, val, sub, tone) { return '<div class="card kpi"><small>' + esc(label) + "</small><strong>" + esc(val) + '</strong><span class="d ' + (tone || "") + '">' + esc(sub) + "</span></div>"; }
  function kpiLink(label, n, href) { return '<a class="card kpi" href="' + href + '" style="text-decoration:none;color:inherit"><small>' + esc(label) + "</small><strong>" + (n || 0) + '</strong><span class="d">Open →</span></a>'; }
  function paintLive(d) {
    var el = $("#live"); if (!el) return;
    if (!d.live.length) { el.innerHTML = '<div class="empty">No trades in flight. Quiet desk.</div>'; return; }
    el.innerHTML = "<table><thead><tr><th>Ref</th><th>Customer</th><th>Amount</th><th>Stage</th><th>In stage</th><th></th></tr></thead><tbody>" + d.live.map(function (t) {
      return '<tr class="click" data-trade="' + t.id + '"><td class="mono">' + esc(t.ref) + "</td><td>@" + esc(t.at_id) + '</td><td class="num">' + esc(t.amount) + " " + esc(t.asset) + '<br><span class="muted">' + ngn(t.ngn_amount) + "</span></td><td>" + stagePill(t.stage) + '</td><td><span class="timer" data-since="' + esc(t.stage_times[t.stage] || t.created_at) + '" data-stage="' + t.stage + '">—</span></td><td>' +
        (can("trades.ops") && ["awaiting_deposit", "confirming", "screening", "credited", "paying"].indexOf(t.stage) >= 0 ? '<button class="btn btn-ghost btn-sm" data-adv="' + t.id + '">Advance</button>' : "") + "</td></tr>";
    }).join("") + "</tbody></table>";
    bindTradeRows(el, function () { VIEWS.dashboard($("main")); });
    paintTimers(d);
  }
  function paintTimers(d) {
    $$(".timer[data-since]").forEach(function (el) {
      var s = (Date.now() - new Date(el.dataset.since).getTime()) / 1000, st = el.dataset.stage;
      var lim = st === "paying" || st === "credited" ? d.sla.payout : d.sla.credit;
      el.textContent = dur(s);
      el.className = "timer" + (st === "awaiting_deposit" || st === "held" ? "" : s > lim ? " slow" : s > lim * 0.7 ? " mid" : "");
    });
  }
  function bindTradeRows(el, after) {
    $$("[data-adv]", el).forEach(function (b) {
      b.onclick = function (e) { e.stopPropagation(); busy(b, function () { return postj("/trades/" + b.dataset.adv + "/advance"); }).then(function (r) { toast("Moved to: " + STAGE_LABEL[r.stage]); after(); }, function () {}); };
    });
    $$("tr[data-trade]", el).forEach(function (r) { r.onclick = function () { openTrade(r.dataset.trade, after); }; });
  }
  function paintAlerts(el, list, compact) {
    if (!list.length) { el.innerHTML = '<div class="empty">No alerts. All good.</div>'; return; }
    el.innerHTML = list.map(function (a) {
      return '<div class="alert-row ' + a.severity + (a.acked_at ? " acked" : "") + '"><header><b>' + esc(a.title) + "</b><time>" + ago(a.created_at) + "</time></header><div>" + esc(a.body) + '</div><div class="muted" style="font-size:12px;display:flex;justify-content:space-between;gap:8px;align-items:center">' +
        "<span>" + (a.telegram_sent ? "Sent to Telegram" : "Telegram: " + esc(a.telegram_error || "pending")) + (a.acked_at ? " · acknowledged by " + esc(a.acked_by_name || "Telegram") : "") + "</span>" +
        (!a.acked_at && can("alerts.ack") ? '<button class="btn btn-ghost btn-sm" data-ack="' + a.id + '" style="--h:30px">Acknowledge</button>' : "") + "</div></div>";
    }).join("");
    $$("[data-ack]", el).forEach(function (b) { b.onclick = function () { busy(b, function () { return postj("/alerts/" + b.dataset.ack + "/ack"); }).then(function () { b.closest(".alert-row").classList.add("acked"); b.remove(); refreshCounts(); }); }; });
  }

  /* ----- trade drawer ----- */
  function openTrade(id, after) {
    get("/trades/" + id).then(function (t) {
      var times = t.stage_times || {}, cur = t.stage, idx = STAGES.indexOf(cur === "held" ? times.held_from : cur);
      var steps = STAGES.map(function (s, i) {
        var cls = i < idx || cur === "paid" ? "done" : i === idx ? "now" : "";
        var prev = i > 0 ? times[STAGES[i - 1]] : null, took = times[s] && prev ? " · " + dur((new Date(times[s]) - new Date(prev)) / 1000) : "";
        return '<div class="step ' + cls + '"><i></i><span>' + STAGE_LABEL[s] + '</span><span class="muted mono">' + (times[s] ? clock(times[s]) + took : "") + "</span></div>";
      }).join("");
      var ops = can("trades.ops") ? '<div class="actions">' +
        (["awaiting_deposit", "confirming", "screening", "credited", "paying"].indexOf(cur) >= 0 ? '<button class="btn btn-primary btn-sm" id="tAdv">Advance stage</button>' : "") +
        (cur === "held" ? '<button class="btn btn-primary btn-sm" id="tRel">Release hold</button>' : ["paid", "failed"].indexOf(cur) < 0 ? '<button class="btn btn-ghost btn-sm" id="tHold">Put on hold</button>' : "") +
        "</div>" : "";
      var d = drawer("Trade " + t.ref,
        "<div>" + stagePill(cur) + (t.hold_reason ? ' <span class="muted">' + esc(t.hold_reason) + "</span>" : "") + "</div>" + ops +
        '<section><h4>Progress</h4><div class="steps">' + steps + "</div></section>" +
        '<section><h4>Details</h4><dl class="kv"><dt>Customer</dt><dd><a href="#/customers/' + t.customer_id + '">@' + esc(t.at_id) + "</a> · " + esc(t.legal_name) + " · Tier " + t.kyc_tier + (t.customer_status === "frozen" ? ' <span class="pill bad">Frozen</span>' : "") + "</dd>" +
        "<dt>Sold</dt><dd>" + esc(t.amount) + " " + esc(t.asset) + " on " + esc(t.network) + " (" + usd(t.usd_value) + ")</dd><dt>Rate</dt><dd>" + ngn(t.rate_ngn) + " / $1 · " + esc(t.tier.toUpperCase()) + "</dd><dt>Customer gets</dt><dd><b>" + ngn(t.ngn_amount) + "</b></dd>" +
        "<dt>Tx hash</dt><dd class=\"mono\">" + esc(t.tx_hash || "—") + "</dd><dt>Risk score</dt><dd>" + t.risk_score + "/100</dd><dt>Autopilot</dt><dd>" + (t.autopilot ? "On" : "Off") + "</dd></dl></section>" +
        '<section><h4>Payouts</h4>' + (t.payouts.length ? t.payouts.map(function (p) { return '<div class="alert-row ' + (p.status === "paid" ? "info" : p.status === "failed" || p.status === "rejected" ? "critical" : "warn") + '"><header><b>' + ngn(p.amount_ngn) + " → " + esc(p.bank.bank || "") + " " + esc(p.bank.account || "") + "</b><time>" + ago(p.created_at) + "</time></header><div>" + esc(p.status.replace("_", " ")) + (p.reason ? " · " + esc(p.reason) : "") + " · fee " + ngn(p.fee_ngn) + "</div>" +
          (p.status === "sent" && can("trades.ops") ? '<div class="actions"><button class="btn btn-ghost btn-sm" data-mark="paid" data-p="' + p.id + '">Bank confirmed</button><button class="btn btn-ghost btn-sm" data-mark="failed" data-p="' + p.id + '">Mark failed</button></div>' : "") + "</div>"; }).join("") : '<p class="muted">None yet.</p>') + "</section>" +
        '<section><h4>Ledger</h4>' + (t.ledger.length ? '<table><tbody>' + t.ledger.map(function (l) { var k = Number(l.amount_kobo) / 100; return '<tr><td class="mono">' + esc(l.account.replace(/user:[0-9a-f-]+:/, "customer:")) + '</td><td class="num" style="text-align:right;color:' + (k < 0 ? "var(--rose)" : "var(--mint)") + '">' + (k < 0 ? "−" : "+") + ngn(Math.abs(k)) + "</td></tr>"; }).join("") + "</tbody></table>" : '<p class="muted">No entries yet.</p>') + "</section>");
      var reopen = function () { d.close(); after && after(); setTimeout(function () { openTrade(id, after); }, 360); };
      var adv = $("#tAdv", d.el); if (adv) adv.onclick = function () { busy(adv, function () { return postj("/trades/" + id + "/advance"); }).then(reopen, function () {}); };
      var hold = $("#tHold", d.el); if (hold) hold.onclick = function () { ask("Hold " + t.ref + "?", "Money stops moving until someone releases it.").then(function (r) { if (r) postj("/trades/" + id + "/hold", { reason: r }).then(reopen, function (e) { toast(e.message, true); }); }); };
      var rel = $("#tRel", d.el); if (rel) rel.onclick = function () { busy(rel, function () { return postj("/trades/" + id + "/release"); }).then(reopen, function () {}); };
      $$("[data-mark]", d.el).forEach(function (b) {
        b.onclick = function () {
          var run = function (reason) { busy(b, function () { return postj("/payouts/" + b.dataset.p + "/mark", { result: b.dataset.mark, reason: reason || undefined }); }).then(reopen, function () {}); };
          if (b.dataset.mark === "failed") ask("Mark payout failed?", "The money goes back to the customer's wallet.", { danger: true, ok: "Mark failed" }).then(function (r) { if (r) run(r); }); else run();
        };
      });
    }, function (e) { toast(e.message, true); });
  }

  /* ----- rates ----- */
  VIEWS.rates = function (main) {
    return get("/rates").then(function (d) {
      var edit = JSON.parse(JSON.stringify(d.published.table)), guard = d.guard, m = d.market.data;
      var canW = can("rates.write");
      main.innerHTML = top("Rates", "Naira per $1 for each tier. Customers see the tier their amount falls in. Version " + (d.published.version ? d.published.version.id + " · published " + ago(d.published.version.decided_at) : "—"),
        (canW ? '<button class="btn btn-ghost btn-sm" id="sug">Suggest from market</button><button class="btn btn-ghost btn-sm" id="reset">Reset</button><button class="btn btn-primary btn-sm" id="pub">Publish rates</button>' : "")) +
        (d.pending.length ? '<section class="card panel" style="margin-bottom:16px;border-color:var(--accent)"><div class="panel-h"><h2>Waiting for a second approver</h2></div>' + d.pending.map(function (p) {
          return '<div class="alert-row warn" style="margin-bottom:8px"><header><b>Version ' + p.id + " · largest change " + p.max_change_pct + "%</b><time>" + ago(p.created_at) + "</time></header><div>Proposed by " + esc(p.created_by_name || "—") + (p.note ? " · " + esc(p.note) : "") + "</div>" +
            '<div class="tbl-wrap"><table><tbody>' + Object.keys(p.table).map(function (a) { return "<tr><td><b>" + a + "</b></td>" + d.tiers.map(function (t) { var o = d.published.table[a] && d.published.table[a][t.id], n = p.table[a][t.id]; return '<td class="num">' + ngn(n) + (o && o !== n ? ' <span class="muted" style="font-size:11px">' + (n > o ? "+" : "") + (n - o) + "</span>" : "") + "</td>"; }).join("") + "</tr>"; }).join("") + "</tbody></table></div>" +
            (can("rates.approve") ? '<div class="actions"><button class="btn btn-primary btn-sm" data-appr="' + p.id + '">Approve and publish</button><button class="btn btn-ghost btn-sm" data-rej="' + p.id + '">Reject</button></div>' : "") + "</div>";
        }).join("") + "</section>" : "") +
        '<section class="card panel"><div class="panel-h"><h2>Rate table</h2><span class="muted" style="font-size:13px">Market: ' + esc(d.market.source) + " · " + ago(d.market.at) + (d.market.stale ? ' <span class="pill warn">stale</span>' : "") + ' · <a href="#" id="refreshM">refresh</a></span></div>' +
        '<div class="tbl-wrap"><table><thead><tr><th>Asset</th><th>Market ₦/$</th>' + d.tiers.map(function (t) { return "<th>" + esc(t.label) + "</th>"; }).join("") + "<th>Status</th></tr></thead><tbody>" +
        d.assets.map(function (a) {
          var mk = m[a.code] ? m[a.code].ngnPerUsd : null;
          return "<tr><td><div class=\"asset\"><i>" + a.code.slice(0, 1) + "</i>" + a.code + '</div></td><td class="num">' + (mk ? ngn(mk) : "—") + "</td>" +
            d.tiers.map(function (t) { return '<td><input class="rate-in" inputmode="numeric" data-a="' + a.code + '" data-t="' + t.id + '" value="' + (edit[a.code] ? edit[a.code][t.id] : "") + '"' + (canW ? "" : " disabled") + '><span class="m" data-m="' + a.code + t.id + '"></span></td>'; }).join("") +
            "<td>" + (a.paused ? '<span class="pill bad" title="' + esc(a.paused_reason) + '">Paused</span>' + (can("assets.pause") ? ' <button class="btn btn-ghost btn-sm" data-unpause="' + a.code + '" style="--h:30px">Resume</button>' : "") : '<span class="pill ok">Live</span>' + (can("assets.pause") ? ' <button class="btn btn-ghost btn-sm" data-pause="' + a.code + '" style="--h:30px">Pause</button>' : "")) + "</td></tr>";
        }).join("") + "</tbody></table></div>" +
        '<div class="legend"><span><b style="color:var(--mint)">Green</b> spread between ' + (guard.floor * 100).toFixed(1) + "% and " + (guard.ceiling * 100).toFixed(1) + '%</span><span><b style="color:var(--rose)">Red</b> below floor: thin margin</span><span><b style="color:var(--amber)">Amber</b> above ceiling: customers may leave</span><span>Changes over ±' + guard.approvalChangePct + "% need a second approver</span></div>" +
        '<p class="hint" style="margin-top:10px">Suggestion = market × (1 − target spread). Targets: ' + d.tiers.map(function (t) { return t.id.toUpperCase() + " " + (guard.targetSpread[t.id] * 100).toFixed(2) + "%"; }).join(" · ") + ". Change them in Settings.</p></section>" +
        '<section class="card panel" style="margin-top:16px"><div class="panel-h"><h2>History</h2></div><div class="tbl-wrap" id="hist"></div></section>';

      function paintSpreads() {
        $$(".rate-in", main).forEach(function (inp) {
          var a = inp.dataset.a, t = inp.dataset.t, v = Number(inp.value), mk = m[a] && m[a].ngnPerUsd, lab = $('[data-m="' + a + t + '"]', main);
          inp.classList.toggle("changed", v !== (d.published.table[a] || {})[t]);
          if (!mk || !v) { lab.textContent = ""; return; }
          var s = (mk - v) / mk; lab.textContent = (s * 100).toFixed(2) + "%";
          lab.className = "m " + (s < guard.floor ? "low" : s > guard.ceiling ? "high" : "ok");
        });
      }
      paintSpreads();
      main.addEventListener("input", function (e) { if (e.target.classList.contains("rate-in")) { e.target.value = e.target.value.replace(/\D/g, ""); edit[e.target.dataset.a][e.target.dataset.t] = Number(e.target.value); paintSpreads(); } });
      var r = $("#refreshM"); r.onclick = function (e) { e.preventDefault(); get("/market?refresh=1").then(function () { VIEWS.rates(main); }); };
      if (canW) {
        $("#reset").onclick = function () { VIEWS.rates(main); };
        $("#sug").onclick = function () {
          var b = this; busy(b, function () { return postj("/rates/suggest"); }).then(function (s) {
            Object.keys(s.table).forEach(function (a) { Object.keys(s.table[a]).forEach(function (t) { var i = $('.rate-in[data-a="' + a + '"][data-t="' + t + '"]', main); if (i) { i.value = s.table[a][t]; edit[a][t] = s.table[a][t]; } }); });
            paintSpreads(); toast("Suggested rates filled in. Review, then publish.");
          });
        };
        $("#pub").onclick = function () {
          var b = this;
          ask("Publish these rates?", "Customers see them immediately unless the change needs a second approver.", { reason: "optional", placeholder: "Note (optional), e.g. \"USDT demand up\"", ok: "Publish" }).then(function (note) {
            if (note === null) return;
            var send = function (force) { return postj("/rates", { table: edit, note: note || undefined, confirmBelowFloor: force }); };
            busy(b, function () { return send(false); }).then(done, function (e) {
              if (e.code !== "below_floor") return;
              ask("Publish below the spread floor?", e.message + ". You may lose money on these tiers.", { reason: false, danger: true, ok: "Publish anyway" }).then(function (ok) { if (ok) busy(b, function () { return send(true); }).then(done, function () {}); });
            });
          });
          function done(r) { toast(r.needsApproval ? "Saved. Waiting for a second approver (" + r.maxChangePct + "% change)." : "Rates published. Version " + r.id); setTimeout(function () { VIEWS.rates(main); }, 900); }
        };
      }
      $$("[data-appr]", main).forEach(function (b) { b.onclick = function () { busy(b, function () { return postj("/rates/" + b.dataset.appr + "/approve"); }).then(function () { toast("Approved and published"); VIEWS.rates(main); }, function () {}); }; });
      $$("[data-rej]", main).forEach(function (b) { b.onclick = function () { ask("Reject version " + b.dataset.rej + "?", "The proposer will see your reason.").then(function (r) { if (r) postj("/rates/" + b.dataset.rej + "/reject", { reason: r }).then(function () { VIEWS.rates(main); }, function (e) { toast(e.message, true); }); }); }; });
      $$("[data-pause]", main).forEach(function (b) { b.onclick = function () { ask("Pause " + b.dataset.pause + " quotes?", "Customers can't start new sales for this coin until you resume.").then(function (r) { if (r) postj("/assets/" + b.dataset.pause + "/pause", { reason: r }).then(function () { VIEWS.rates(main); }); }); }; });
      $$("[data-unpause]", main).forEach(function (b) { b.onclick = function () { postj("/assets/" + b.dataset.unpause + "/unpause").then(function () { VIEWS.rates(main); }); }; });
      get("/rates/history").then(function (h) {
        $("#hist").innerHTML = "<table><thead><tr><th>Version</th><th>Status</th><th>Change</th><th>By</th><th>Approved by</th><th>When</th><th>Note</th></tr></thead><tbody>" + h.map(function (v) {
          return "<tr><td>v" + v.id + "</td><td>" + '<span class="pill ' + (v.status === "published" ? "ok" : v.status === "pending" ? "warn" : v.status === "rejected" ? "bad" : "") + '">' + v.status + "</span></td><td>" + (v.max_change_pct != null ? v.max_change_pct + "%" : "—") + "</td><td>" + esc(v.created_by || "System") + "</td><td>" + esc(v.approved_by || "—") + "</td><td>" + ago(v.created_at) + '</td><td class="muted">' + esc(v.note || "") + "</td></tr>";
        }).join("") + "</tbody></table>";
      });
    });
  };

  /* ----- trades ----- */
  VIEWS.trades = function (main) {
    var stage = "", q = "";
    main.innerHTML = top("Trades", "Every sale, from deposit to bank.") +
      '<div class="filters"><input class="input" id="tq" placeholder="Search ref, @ID or tx hash" type="search">' +
      ["", "awaiting_deposit", "confirming", "screening", "credited", "paying", "held", "paid"].map(function (s) { return '<button class="chip' + (s === "" ? " on" : "") + '" data-s="' + s + '">' + (s ? STAGE_LABEL[s] : "All") + "</button>"; }).join("") +
      '</div><section class="card panel"><div class="tbl-wrap" id="tt"><div class="skeleton"></div></div></section>';
    var t; $("#tq").oninput = function () { clearTimeout(t); t = setTimeout(function () { q = $("#tq").value; load(); }, 250); };
    $$(".chip", main).forEach(function (c) { c.onclick = function () { $$(".chip", main).forEach(function (x) { x.classList.toggle("on", x === c); }); stage = c.dataset.s; load(); }; });
    function load() {
      return get("/trades?" + new URLSearchParams({ stage: stage, q: q }).toString().replace(/stage=&/, "")).then(function (rows) {
        var el = $("#tt"); if (!el) return;
        el.innerHTML = rows.length ? "<table><thead><tr><th>Ref</th><th>Customer</th><th>Sold</th><th>Rate</th><th>Naira</th><th>Stage</th><th>Started</th><th></th></tr></thead><tbody>" + rows.map(function (r) {
          return '<tr class="click" data-trade="' + r.id + '"><td class="mono">' + esc(r.ref) + "</td><td>@" + esc(r.at_id) + '</td><td class="num">' + esc(r.amount) + " " + esc(r.asset) + '<br><span class="muted">' + usd(r.usd_value) + '</span></td><td class="num">' + ngn(r.rate_ngn) + " <span class=\"muted\">" + r.tier.toUpperCase() + '</span></td><td class="num"><b>' + ngn(r.ngn_amount) + "</b></td><td>" + stagePill(r.stage) + '</td><td class="muted">' + ago(r.created_at) + "</td><td>" +
            (can("trades.ops") && ["awaiting_deposit", "confirming", "screening", "credited", "paying"].indexOf(r.stage) >= 0 ? '<button class="btn btn-ghost btn-sm" data-adv="' + r.id + '">Advance</button>' : "") + "</td></tr>";
        }).join("") + "</tbody></table>" : '<div class="empty">No trades match.</div>';
        bindTradeRows(el, load);
      });
    }
    every(10000, load);
    return load();
  };

  /* ----- payouts ----- */
  VIEWS.payouts = function (main) {
    var st = "pending_approval";
    main.innerHTML = top("Payouts", "Large or risky payouts wait here for a human. Rejected or failed payouts return to the customer's wallet.") +
      '<div class="filters">' + [["pending_approval", "Needs approval"], ["sent", "In flight"], ["paid", "Paid"], ["failed", "Failed"], ["rejected", "Rejected"]].map(function (s, i) { return '<button class="chip' + (i ? "" : " on") + '" data-s="' + s[0] + '">' + s[1] + "</button>"; }).join("") +
      '</div><section class="card panel"><div class="tbl-wrap" id="pt"></div></section>';
    $$(".chip", main).forEach(function (c) { c.onclick = function () { $$(".chip", main).forEach(function (x) { x.classList.toggle("on", x === c); }); st = c.dataset.s; load(); }; });
    function load() {
      return get("/payouts?status=" + st).then(function (rows) {
        $("#pt").innerHTML = rows.length ? "<table><thead><tr><th>Customer</th><th>Amount</th><th>Bank</th><th>Trade</th><th>Risk</th><th>Created</th><th></th></tr></thead><tbody>" + rows.map(function (p) {
          return "<tr><td>@" + esc(p.at_id) + '</td><td class="num"><b>' + ngn(p.amount_ngn) + '</b><br><span class="muted">fee ' + ngn(p.fee_ngn) + "</span></td><td>" + esc(p.bank.bank || "") + '<br><span class="mono muted">' + esc(p.bank.account || "") + " " + esc(p.bank.name || "") + '</span></td><td class="mono">' + esc(p.trade_ref || "—") + "</td><td>" + (p.risk_score >= 30 ? '<span class="pill bad">' + p.risk_score + "</span>" : p.risk_score) + '</td><td class="muted">' + ago(p.created_at) + (p.reason ? "<br>" + esc(p.reason) : "") + "</td><td>" +
            (p.status === "pending_approval" && can("payouts.approve") ? '<div class="actions"><button class="btn btn-primary btn-sm" data-ok="' + p.id + '">Approve</button><button class="btn btn-ghost btn-sm" data-no="' + p.id + '">Reject</button></div>' : "") + "</td></tr>";
        }).join("") + "</tbody></table>" : '<div class="empty">Nothing here.</div>';
        $$("[data-ok]", main).forEach(function (b) { b.onclick = function () { busy(b, function () { return postj("/payouts/" + b.dataset.ok + "/approve"); }).then(function () { toast("Payout sent to the bank"); load(); refreshCounts(); }, function () {}); }; });
        $$("[data-no]", main).forEach(function (b) { b.onclick = function () { ask("Reject this payout?", "The money returns to the customer's wallet.", { danger: true, ok: "Reject payout" }).then(function (r) { if (r) postj("/payouts/" + b.dataset.no + "/reject", { reason: r }).then(function () { load(); refreshCounts(); }, function (e) { toast(e.message, true); }); }); }; });
      });
    }
    return load();
  };

  /* ----- KYC ----- */
  VIEWS.kyc = function (main) {
    var st = "pending";
    main.innerHTML = top("KYC review", "Tier 1: BVN or NIN + selfie · Tier 2: both IDs + address · Tier 3: documents + source of funds") +
      '<div class="filters">' + [["pending", "Waiting"], ["approved", "Approved"], ["rejected", "Rejected"]].map(function (s, i) { return '<button class="chip' + (i ? "" : " on") + '" data-s="' + s[0] + '">' + s[1] + "</button>"; }).join("") +
      '</div><section class="card panel"><div class="tbl-wrap" id="kt"></div></section>';
    $$(".chip", main).forEach(function (c) { c.onclick = function () { $$(".chip", main).forEach(function (x) { x.classList.toggle("on", x === c); }); st = c.dataset.s; load(); }; });
    function load() {
      return get("/kyc?status=" + st).then(function (rows) {
        $("#kt").innerHTML = rows.length ? "<table><thead><tr><th>Customer</th><th>Check</th><th>For tier</th><th>Match</th><th>Submitted</th><th></th></tr></thead><tbody>" + rows.map(function (k) {
          var sc = k.match_score == null ? '<span class="muted">Manual</span>' : '<span class="pill ' + (k.match_score >= 85 ? "ok" : k.match_score >= 70 ? "warn" : "bad") + '">' + k.match_score + "%</span>";
          return '<tr><td><a href="#/customers/' + k.customer_id + '">@' + esc(k.at_id) + "</a><br><span class=\"muted\">" + esc(k.legal_name) + " · now Tier " + k.kyc_tier + "</span></td><td><b>" + esc(k.type) + "</b></td><td>Tier " + k.target_tier + "</td><td>" + sc + '</td><td class="muted">' + ago(k.created_at) + (k.reason ? "<br>" + esc(k.reason) : "") + "</td><td>" +
            (k.status === "pending" && can("kyc.review") ? '<div class="actions"><button class="btn btn-primary btn-sm" data-ok="' + k.id + '">Approve</button><button class="btn btn-ghost btn-sm" data-no="' + k.id + '">Reject</button></div>' : "") + "</td></tr>";
        }).join("") + "</tbody></table>" : '<div class="empty">Queue is clear.</div>';
        $$("[data-ok]", main).forEach(function (b) { b.onclick = function () { busy(b, function () { return postj("/kyc/" + b.dataset.ok + "/approve", {}); }).then(function () { load(); refreshCounts(); }, function () {}); }; });
        $$("[data-no]", main).forEach(function (b) { b.onclick = function () { ask("Reject this check?", "The customer sees this reason and can try again.", { placeholder: "e.g. Selfie doesn't match the BVN photo" }).then(function (r) { if (r) postj("/kyc/" + b.dataset.no + "/reject", { reason: r }).then(function () { load(); refreshCounts(); }, function (e) { toast(e.message, true); }); }); }; });
      });
    }
    return load();
  };

  /* ----- customers ----- */
  VIEWS.customers = function (main, args) {
    var q = "";
    main.innerHTML = top("Customers", "Full verified records. Exports and freezes are logged.") +
      '<div class="filters"><input class="input" id="cq" placeholder="Search @ID, name, phone or email" type="search"></div><section class="card panel"><div class="tbl-wrap" id="ct"></div></section>';
    var t; $("#cq").oninput = function () { clearTimeout(t); t = setTimeout(function () { q = $("#cq").value; load(); }, 250); };
    function load() {
      return get("/customers?q=" + encodeURIComponent(q)).then(function (rows) {
        $("#ct").innerHTML = rows.length ? "<table><thead><tr><th>Customer</th><th>Contact</th><th>KYC</th><th>Trades</th><th>Volume</th><th>Status</th><th>Joined</th></tr></thead><tbody>" + rows.map(function (c) {
          return '<tr class="click" data-c="' + c.id + '"><td><b>@' + esc(c.at_id) + "</b><br>" + esc(c.legal_name) + '</td><td class="muted">' + esc(c.phone || "") + "<br>" + esc(c.email || "") + "</td><td>Tier " + c.kyc_tier + "</td><td>" + c.trades + '</td><td class="num">' + usd(c.volume_usd) + "</td><td>" + (c.status === "frozen" ? '<span class="pill bad">Frozen</span>' : '<span class="pill ok">Active</span>') + '</td><td class="muted">' + ago(c.created_at) + "</td></tr>";
        }).join("") + "</tbody></table>" : '<div class="empty">No customers match.</div>';
        $$("tr[data-c]", main).forEach(function (r) { r.onclick = function () { openCustomer(r.dataset.c, load); }; });
      });
    }
    if (args[0]) openCustomer(args[0], load);
    return load();
  };
  function openCustomer(id, after) {
    get("/customers/" + id).then(function (c) {
      var d = drawer("@" + c.at_id,
        '<div class="actions">' + (c.status === "frozen" ? '<span class="pill bad">Frozen</span> <span class="muted">' + esc(c.frozen_reason) + "</span>" : '<span class="pill ok">Active</span>') + "</div>" +
        '<div class="actions">' + (can("customers.freeze") ? (c.status === "frozen" ? '<button class="btn btn-primary btn-sm" id="cUnf">Unfreeze</button>' : '<button class="btn btn-ghost btn-sm" id="cFrz">Freeze account</button>') : "") +
        (can("customers.export") ? '<button class="btn btn-ghost btn-sm" id="cExp">Export full record</button>' : "") + "</div>" +
        '<section><h4>Identity</h4><dl class="kv"><dt>Legal name</dt><dd>' + esc(c.legal_name) + "</dd><dt>Phone</dt><dd>" + esc(c.phone || "—") + "</dd><dt>Email</dt><dd>" + esc(c.email || "—") + "</dd><dt>KYC tier</dt><dd>Tier " + c.kyc_tier + "</dd><dt>Risk score</dt><dd>" + c.risk_score + "/100</dd><dt>Wallet</dt><dd><b>" + ngn(c.balance_ngn) + "</b></dd><dt>Bank</dt><dd>" + (c.default_bank ? esc(c.default_bank.bank + " · " + c.default_bank.account + " · " + (c.default_bank.name || "")) : "—") + "</dd><dt>Autopilot</dt><dd>" + (c.autopilot ? "On" : "Off") + "</dd><dt>Joined</dt><dd>" + new Date(c.created_at).toLocaleDateString("en-GB") + "</dd></dl></section>" +
        '<section><h4>Trades (' + c.trades.length + ")</h4>" + (c.trades.length ? '<table><tbody>' + c.trades.slice(0, 15).map(function (t) { return '<tr class="click" data-trade="' + t.id + '"><td class="mono">' + esc(t.ref) + '</td><td class="num">' + esc(t.amount) + " " + esc(t.asset) + '</td><td class="num">' + ngn(t.ngn_amount) + "</td><td>" + stagePill(t.stage) + "</td></tr>"; }).join("") + "</tbody></table>" : '<p class="muted">None.</p>') + "</section>" +
        '<section><h4>KYC checks</h4>' + (c.kyc.length ? '<table><tbody>' + c.kyc.map(function (k) { return "<tr><td>" + esc(k.type) + "</td><td>Tier " + k.target_tier + '</td><td><span class="pill ' + (k.status === "approved" ? "ok" : k.status === "rejected" ? "bad" : "warn") + '">' + k.status + '</span></td><td class="muted">' + ago(k.created_at) + "</td></tr>"; }).join("") + "</tbody></table>" : '<p class="muted">None.</p>') + "</section>" +
        '<section><h4>Referrals</h4>' + (c.referrals.length ? c.referrals.map(function (r) { return "<div>@" + esc(r.at_id) + " · " + usd(r.volume_usd) + " traded · " + esc(r.status) + "</div>"; }).join("") : '<p class="muted">None.</p>') + "</section>");
      var reopen = function () { d.close(); after && after(); setTimeout(function () { openCustomer(id, after); }, 360); };
      $$("[data-trade]", d.el).forEach(function (r) { r.onclick = function () { d.close(); setTimeout(function () { openTrade(r.dataset.trade); }, 300); }; });
      var f = $("#cFrz", d.el); if (f) f.onclick = function () { ask("Freeze @" + c.at_id + "?", "All sales, sends and withdrawals stop until compliance unfreezes.", { danger: true, ok: "Freeze", min: 5 }).then(function (r) { if (r) postj("/customers/" + c.id + "/freeze", { reason: r }).then(reopen, function (e) { toast(e.message, true); }); }); };
      var u = $("#cUnf", d.el); if (u) u.onclick = function () { ask("Unfreeze @" + c.at_id + "?", "Money can move again.", { min: 5 }).then(function (r) { if (r) postj("/customers/" + c.id + "/unfreeze", { reason: r }).then(reopen, function (e) { toast(e.message, true); }); }); };
      var x = $("#cExp", d.el); if (x) x.onclick = function () {
        ask("Export full record?", "For a regulator or law-enforcement request. The export is logged with your name.", { placeholder: "Request reference, e.g. EFCC/2026/0142", ok: "Download" }).then(function (r) {
          if (!r) return;
          var a = document.createElement("a"); a.href = "/api/v1/customers/" + c.id + "/export?reason=" + encodeURIComponent(r); a.download = ""; document.body.append(a); a.click(); a.remove();
        });
      };
    }, function (e) { toast(e.message, true); });
  }

  /* ----- chats ----- */
  var SAVED = ["Hi! Looking at this now.", "Your deposit is confirming on the network. Usually under 2 minutes.", "Paid. Please check your bank app.", "We'll never ask for your PIN, OTP or password."];
  VIEWS.chats = function (main, args) {
    var cur = args[0] || null;
    main.innerHTML = top("Support chats", "Reply within " + "3 minutes; slower replies alert the desk.") + '<div class="inbox"><div class="threads" id="th"></div><div class="convo" id="cv"><div class="empty">Pick a conversation.</div></div></div>';
    function loadList() {
      return get("/chats").then(function (rows) {
        var el = $("#th"); if (!el) return;
        el.innerHTML = rows.length ? rows.map(function (c) {
          return '<button class="thread' + (c.id === cur ? " on" : "") + '" data-id="' + c.id + '"><b><span>@' + esc(c.at_id) + "</span>" + (c.waiting ? '<span class="dot" title="Waiting for reply"></span>' : "") + "</b><span>" + esc(c.last_body || "") + "</span><span>" + ago(c.last_customer_at || c.created_at) + (c.assignee ? " · " + esc(c.assignee) : "") + "</span></button>";
        }).join("") : '<div class="empty">No open chats.</div>';
        $$(".thread", el).forEach(function (b) { b.onclick = function () { cur = b.dataset.id; history.replaceState(null, "", "#/chats/" + cur); $$(".thread", el).forEach(function (x) { x.classList.toggle("on", x === b); }); loadChat(); }; });
      });
    }
    function loadChat() {
      if (!cur) return;
      return get("/chats/" + cur).then(function (c) {
        var el = $("#cv"); if (!el) return;
        var keep = $("#rin") ? $("#rin").value : "";
        el.innerHTML = '<div class="convo-h"><div><b>@' + esc(c.at_id) + '</b> <span class="muted">' + esc(c.legal_name) + " · Tier " + c.kyc_tier + "</span>" + (c.trade_ref ? '<br><span class="muted" style="font-size:13px">Linked: ' + esc(c.trade_ref) + " · " + esc(c.trade_amount) + " " + esc(c.trade_asset) + " · " + esc(STAGE_LABEL[c.trade_stage] || "") + "</span>" : "") + "</div>" +
          '<div class="actions"><select class="chip" id="cst">' + ["open", "waiting", "resolved"].map(function (s) { return '<option value="' + s + '"' + (s === c.status ? " selected" : "") + ">" + s[0].toUpperCase() + s.slice(1) + "</option>"; }).join("") + "</select></div></div>" +
          '<div class="msgs" id="ms">' + c.messages.map(function (m) {
            return '<div class="msg ' + (m.sender === "admin" ? "me" : m.sender === "note" ? "note" : "") + '">' + esc(m.body) + "<small>" + (m.sender === "note" ? "Internal note · " : "") + (m.admin_name ? esc(m.admin_name) + " · " : "") + clock(m.created_at) + "</small></div>";
          }).join("") + "</div>" +
          (can("chats.write") ? '<div class="saved">' + SAVED.map(function (s, i) { return '<button class="chip" data-sv="' + i + '">' + esc(s.slice(0, 28)) + "…</button>"; }).join("") + '</div><form class="reply" id="rf"><input class="input" id="rin" placeholder="Reply to @' + esc(c.at_id) + '" autocomplete="off" maxlength="2000"><label class="hint" style="display:flex;gap:6px;align-items:center"><input type="checkbox" id="rnote"> Internal note</label><button class="btn btn-primary btn-sm" type="submit">Send</button></form>' : "");
        var ms = $("#ms"); ms.scrollTop = ms.scrollHeight;
        if (!can("chats.write")) return;
        $("#rin").value = keep;
        $$("[data-sv]", el).forEach(function (b) { b.onclick = function () { $("#rin").value = SAVED[b.dataset.sv]; $("#rin").focus(); }; });
        $("#cst").onchange = function () { postj("/chats/" + cur + "/status", { status: this.value }).then(loadList); };
        $("#rf").onsubmit = function (e) {
          e.preventDefault(); var v = $("#rin").value.trim(); if (!v) return;
          var btn = $("#rf button");
          busy(btn, function () { return postj("/chats/" + cur + "/messages", { body: v, internal: $("#rnote").checked }); }).then(function () { $("#rin").value = ""; loadChat(); loadList(); refreshCounts(); }, function () {});
        };
      });
    }
    every(5000, function () { loadList(); if (cur && !($("#rin") && document.activeElement === $("#rin") && $("#rin").value)) loadChat(); });
    return loadList().then(loadChat);
  };

  /* ----- alerts ----- */
  VIEWS.alerts = function (main) {
    var open = true;
    main.innerHTML = top("Alerts", "Everything the monitor raised. Each alert also goes to the desk's Telegram group with an Acknowledge button.",
      '<button class="btn btn-ghost btn-sm" id="tg">Send test to Telegram</button>' + (can("alerts.ack") ? '<button class="btn btn-ghost btn-sm" id="ackAll">Acknowledge all</button>' : "")) +
      '<div class="filters"><button class="chip on" data-o="1">Open</button><button class="chip" data-o="0">All</button></div><div class="stack" id="al"></div>';
    $$(".chip", main).forEach(function (c) { c.onclick = function () { $$(".chip", main).forEach(function (x) { x.classList.toggle("on", x === c); }); open = c.dataset.o === "1"; load(); }; });
    $("#tg").onclick = function () { var b = this; busy(b, function () { return postj("/alerts/test"); }).then(function (r) { toast(r.telegram === "sent" ? "Test sent. Check the Telegram group." : "Saved, but Telegram: " + r.telegram, r.telegram !== "sent"); load(); }, function () {}); };
    var aa = $("#ackAll"); if (aa) aa.onclick = function () { busy(aa, function () { return postj("/alerts/ack-all"); }).then(function () { load(); refreshCounts(); }, function () {}); };
    function load() { return get("/alerts" + (open ? "?open=1" : "")).then(function (rows) { var el = $("#al"); if (el) paintAlerts(el, rows); }); }
    every(10000, load);
    return load();
  };

  /* ----- audit ----- */
  VIEWS.audit = function (main) {
    main.innerHTML = top("Audit log", "Append-only and hash-chained: each entry seals the one before it, so any edit or deletion is detectable.", '<button class="btn btn-primary btn-sm" id="ver">Verify chain</button>') +
      '<div id="vres"></div><div class="filters"><input class="input" id="aq" placeholder="Search action, entity or person" type="search"></div><section class="card panel"><div class="tbl-wrap" id="at"></div></section>';
    $("#ver").onclick = function () {
      var b = this; busy(b, function () { return get("/audit/verify"); }).then(function (v) {
        $("#vres").innerHTML = '<div class="alert-row ' + (v.chain.ok && v.ledger.ok ? "info" : "critical") + '" style="margin-bottom:14px"><b>' + (v.chain.ok ? "Audit chain intact: " + v.chain.rows + " entries verified" : "Chain broken at entry #" + v.chain.brokenAt + ". Investigate immediately.") + "</b><div>" + (v.ledger.ok ? "Ledger balances: every transaction sums to zero." : "Unbalanced ledger transactions: " + v.ledger.unbalanced.length) + "</div></div>";
      }, function () {});
    };
    var t; $("#aq").oninput = function () { clearTimeout(t); t = setTimeout(load, 250); };
    function load() {
      return get("/audit?q=" + encodeURIComponent($("#aq").value)).then(function (rows) {
        $("#at").innerHTML = "<table><thead><tr><th>#</th><th>When</th><th>Who</th><th>Action</th><th>On</th><th>Change</th><th>Seal</th></tr></thead><tbody>" + rows.map(function (r) {
          var ch = r.after ? JSON.stringify(r.after) : ""; if (ch.length > 120) ch = ch.slice(0, 120) + "…";
          return "<tr><td>" + r.id + '</td><td class="muted num">' + new Date(r.at).toLocaleString("en-GB") + "</td><td>" + esc(r.actor_label.replace(/ <.*>/, "")) + "</td><td><b>" + esc(r.action) + "</b></td><td>" + esc(r.entity) + " " + esc(r.entity_id || "") + '</td><td class="mono muted">' + esc(ch) + '</td><td class="mono muted" title="' + r.hash + '">' + r.hash.slice(0, 10) + "</td></tr>";
        }).join("") + "</tbody></table>";
      });
    }
    return load();
  };

  /* ----- settings ----- */
  var SETTINGS = [
    ["Rates", [["spread_floor", "Spread floor", "%"], ["spread_ceiling", "Spread ceiling", "%"], ["approval_change_pct", "Second approver above (± %)", "raw"], ["market_pause_pct", "Pause quotes if market moves (%)", "raw"], ["target_spread.t1", "Target spread T1", "%"], ["target_spread.t2", "Target spread T2", "%"], ["target_spread.t3", "Target spread T3", "%"], ["target_spread.t4", "Target spread T4", "%"]]],
    ["Speed targets", [["sla_credit_sec", "Deposit → credit (seconds)", "raw"], ["sla_payout_sec", "Credit → bank (seconds)", "raw"], ["chat_reply_sec", "Chat first reply (seconds)", "raw"]]],
    ["Money", [["payout_approval_ngn", "Payout needs approval from (₦)", "raw"], ["payout_fee_ngn", "Withdrawal fee (₦)", "raw"], ["float_ngn", "Payout float now (₦)", "raw"], ["float_alert_ngn", "Alert when float below (₦)", "raw"], ["large_trade_usd", "Large trade alert from ($)", "raw"]]],
    ["Referrals", [["referral_bonus_usd", "Bonus per qualified friend ($)", "raw"], ["referral_threshold_usd", "Friend must trade ($)", "raw"]]],
  ];
  VIEWS.settings = function (main) {
    return get("/settings").then(function (d) {
      var s = d.settings, ro = !can("*");
      var val = function (k) { var p = k.split("."); return p.length > 1 ? s[p[0]][p[1]] : s[k]; };
      main.innerHTML = top("Settings", ro ? "Only super admins can change these." : "Changes are logged in the audit trail.", ro ? "" : '<button class="btn btn-primary btn-sm" id="save">Save changes</button>') +
        SETTINGS.map(function (g) {
          return '<section class="card panel" style="margin-bottom:16px"><div class="panel-h"><h2>' + g[0] + '</h2></div><div class="set-grid">' + g[1].map(function (f) {
            var v = val(f[0]); if (f[2] === "%") v = +(v * 100).toFixed(3);
            return '<div class="field"><label for="s_' + f[0] + '">' + f[1] + (f[2] === "%" ? " (%)" : "") + '</label><input class="input" id="s_' + f[0] + '" data-k="' + f[0] + '" data-u="' + f[2] + '" inputmode="decimal" value="' + esc(v) + '"' + (ro ? " disabled" : "") + "></div>";
          }).join("") + "</div></section>";
        }).join("") +
        '<section class="card panel" style="margin-bottom:16px"><div class="panel-h"><h2>Demo mode</h2></div><label class="switch" style="display:flex;gap:10px;align-items:center"><input type="checkbox" id="demo"' + (s.demo_mode ? " checked" : "") + (ro ? " disabled" : "") + '> Allow "Simulate a deposit" on the dashboard (turn off in production)</label></section>' +
        '<section class="card panel"><div class="panel-h"><h2>Integrations</h2></div><dl class="kv"><dt>Telegram</dt><dd>' + (d.integrations.telegram ? '<span class="pill ok">Connected</span>' : '<span class="pill warn">Not set</span> <span class="hint">Add <code>TELEGRAM_BOT_TOKEN</code> and <code>TELEGRAM_CHAT_ID</code> in Vercel</span>') + "</dd><dt>CoinGecko key</dt><dd>" + (d.integrations.coingeckoKey ? '<span class="pill ok">Set</span>' : '<span class="pill">Public tier</span>') + "</dd><dt>Daily cron</dt><dd>" + (d.integrations.cron ? '<span class="pill ok">Protected</span>' : '<span class="pill warn">Set <code>CRON_SECRET</code></span>') + "</dd></dl></section>";
      var sv = $("#save"); if (!sv) return;
      sv.onclick = function () {
        var out = { target_spread: Object.assign({}, s.target_spread) }, bad = null;
        $$("[data-k]", main).forEach(function (i) {
          var n = Number(i.value); if (i.value === "" || isNaN(n)) bad = i.previousElementSibling.textContent;
          if (i.dataset.u === "%") n = n / 100;
          var p = i.dataset.k.split("."); if (p.length > 1) out[p[0]][p[1]] = n; else out[p[0]] = n;
        });
        if (bad) return toast("Check: " + bad, true);
        out.demo_mode = $("#demo").checked;
        ["sla_credit_sec", "sla_payout_sec", "chat_reply_sec", "payout_approval_ngn", "payout_fee_ngn"].forEach(function (k) { out[k] = Math.round(out[k]); });
        busy(sv, function () { return api("PUT", "/settings", out); }).then(function () { toast("Settings saved"); }, function () {});
      };
    });
  };

  /* ----- team ----- */
  VIEWS.admins = function (main) {
    return get("/admins").then(function (d) {
      main.innerHTML = top("Team", "Invite people by role. Each role sees only what it needs.", '<button class="btn btn-primary btn-sm" id="inv">Invite admin</button>') +
        '<section class="card panel"><div class="tbl-wrap"><table><thead><tr><th>Name</th><th>Roles</th><th>2FA</th><th>Telegram ID</th><th>Last sign-in</th><th></th></tr></thead><tbody>' + d.admins.map(function (a) {
          return "<tr" + (a.disabled ? ' style="opacity:.5"' : "") + "><td><b>" + esc(a.name) + '</b><br><span class="muted">' + esc(a.email) + "</span></td><td>" + a.roles.map(function (r) { return '<span class="pill">' + r.replace("_", " ") + "</span>"; }).join(" ") + "</td><td>" + (a.totp_enabled ? '<span class="pill ok">On</span>' : '<span class="pill warn">Off</span>') + '</td><td class="mono">' + esc(a.telegram_user_id || "—") + '</td><td class="muted">' + ago(a.last_login_at) + "</td><td>" +
            (a.id !== me.id ? '<button class="btn btn-ghost btn-sm" data-ed="' + a.id + '">Edit</button>' : '<button class="btn btn-ghost btn-sm" data-ed="' + a.id + '">Telegram</button>') + "</td></tr>";
        }).join("") + "</tbody></table></div>" +
        (d.invites.length ? '<h4 style="margin:18px 0 8px">Pending invites</h4>' + d.invites.map(function (i) { return '<div class="alert-row warn" style="margin-bottom:8px"><header><b>' + esc(i.name) + " · " + esc(i.email) + "</b><time>expires " + ago(i.expires_at).replace(" ago", "") + "</time></header><div>" + esc(i.roles.join(", ")) + ' <button class="btn btn-ghost btn-sm" data-rv="' + i.id + '" style="--h:28px">Revoke</button></div></div>'; }).join("") : "") + "</section>" +
        '<section class="card panel" style="margin-top:16px"><div class="panel-h"><h2>Roles</h2></div><dl class="kv"><dt>Super admin</dt><dd>Everything, including settings and team.</dd><dt>Rates</dt><dd>Set, publish and approve rates; pause coins.</dd><dt>Ops</dt><dd>Trades, payouts, alerts.</dd><dt>Compliance</dt><dd>KYC, freezes, exports, audit log.</dd><dt>Support</dt><dd>Customer chats.</dd></dl></section>';
      var roleBoxes = function (sel) { return '<div class="roles">' + d.roles.map(function (r) { return '<label><input type="checkbox" value="' + r + '"' + (sel.indexOf(r) >= 0 ? " checked" : "") + "> " + r.replace("_", " ") + "</label>"; }).join("") + "</div>"; };
      $("#inv").onclick = function () {
        var m = overlay('<h3>Invite an admin</h3><div class="field"><label>Name</label><input class="input" id="iN"></div><div class="field"><label>Work email</label><input class="input" id="iE" type="email"></div><div class="field"><label>Roles</label>' + roleBoxes(["support"]) + '</div><div class="err"></div><div class="actions" style="justify-content:flex-end"><button class="btn btn-ghost btn-sm" data-close>Cancel</button><button class="btn btn-primary btn-sm" id="iGo">Create invite link</button></div>', "modal");
        $("#iGo", m.el).onclick = function () {
          var b = this, roles = $$(".roles input:checked", m.el).map(function (x) { return x.value; });
          postj("/admins", { name: $("#iN", m.el).value, email: $("#iE", m.el).value, roles: roles }).then(function (r) {
            m.el.innerHTML = '<h3>Invite ready</h3><p>Send this link to them privately. It works once and expires in 48 hours.</p><div class="copy-box"><input class="input" readonly value="' + esc(r.link) + '"><button class="btn btn-primary btn-sm" id="cp">Copy</button></div><div class="actions" style="justify-content:flex-end"><button class="btn btn-ghost btn-sm" id="dn">Done</button></div>';
            $("#cp", m.el).onclick = function () { navigator.clipboard.writeText(r.link).then(function () { toast("Link copied"); }); };
            $("#dn", m.el).onclick = function () { m.close(); VIEWS.admins(main); };
          }, function (e) { $(".err", m.el).textContent = e.message; });
        };
      };
      $$("[data-rv]", main).forEach(function (b) { b.onclick = function () { api("DELETE", "/invites/" + b.dataset.rv).then(function () { VIEWS.admins(main); }); }; });
      $$("[data-ed]", main).forEach(function (b) {
        b.onclick = function () {
          var a = d.admins.find(function (x) { return x.id === b.dataset.ed; }), self = a.id === me.id;
          var m = overlay("<h3>" + esc(a.name) + "</h3>" + (self ? "" : '<div class="field"><label>Roles</label>' + roleBoxes(a.roles) + "</div>") +
            '<div class="field"><label>Telegram user ID <span class="hint">(lets them acknowledge alerts from Telegram)</span></label><input class="input" id="eT" inputmode="numeric" value="' + esc(a.telegram_user_id || "") + '"></div>' +
            (self ? "" : '<label class="switch"><input type="checkbox" id="eD"' + (a.disabled ? " checked" : "") + "> Disable this admin (signs them out everywhere)</label>") +
            '<div class="err"></div><div class="actions" style="justify-content:flex-end"><button class="btn btn-ghost btn-sm" data-close>Cancel</button><button class="btn btn-primary btn-sm" id="eGo">Save</button></div>', "modal");
          $("#eGo", m.el).onclick = function () {
            var body = { telegramUserId: $("#eT", m.el).value.trim() || null };
            if (!self) { body.roles = $$(".roles input:checked", m.el).map(function (x) { return x.value; }); body.disabled = $("#eD", m.el).checked; }
            postj("/admins/" + a.id + "/update", body).then(function () { m.close(); VIEWS.admins(main); }, function (e) { $(".err", m.el).textContent = e.message; });
          };
        };
      });
    });
  };

  /* ----- my account ----- */
  VIEWS.account = function (main) {
    return get("/auth/me").then(function (m) {
      main.innerHTML = top("Your account", esc(m.email)) +
        '<div class="grid two"><section class="card panel"><div class="panel-h"><h2>Two-step sign-in</h2>' + (m.totpEnabled ? '<span class="pill ok">On</span>' : '<span class="pill warn">Off</span>') + "</div>" +
        (m.totpEnabled ? '<p class="muted">Your account asks for a 6-digit code from your authenticator app at every sign-in.</p>' : '<p class="muted">Strongly recommended for anyone who can move money or change rates.</p><button class="btn btn-primary btn-sm" id="tStart">Set up authenticator</button><div id="tBox"></div>') +
        '</section><section class="card panel"><div class="panel-h"><h2>Change password</h2></div><form class="stack" id="pwf"><div class="field"><label>Current password</label><input class="input" type="password" id="pc" autocomplete="current-password"></div><div class="field"><label>New password (12+ characters)</label><input class="input" type="password" id="pn" autocomplete="new-password"></div><div class="err"></div><button class="btn btn-primary btn-sm" type="submit">Update password</button><p class="hint">Signs you out on your other devices.</p></form></section></div>';
      var ts = $("#tStart");
      if (ts) ts.onclick = function () {
        postj("/auth/totp/setup").then(function (r) {
          $("#tBox").innerHTML = '<div class="stack" style="margin-top:14px"><p class="muted">In Google Authenticator, 1Password or Authy, add an account with this key:</p><div class="copy-box"><input class="input" readonly value="' + esc(r.secret) + '"><button class="btn btn-ghost btn-sm" id="tCp" type="button">Copy</button></div><div class="field"><label>Then enter the 6-digit code it shows</label><input class="input" id="tCode" inputmode="numeric" maxlength="6"></div><div class="err" id="tErr"></div><button class="btn btn-primary btn-sm" id="tOn">Turn on</button></div>';
          $("#tCp").onclick = function () { navigator.clipboard.writeText(r.secret).then(function () { toast("Key copied"); }); };
          $("#tOn").onclick = function () { var b = this; busy(b, function () { return postj("/auth/totp/enable", { code: $("#tCode").value }); }).then(function () { toast("Two-step sign-in is on"); VIEWS.account(main); }, function (e) { $("#tErr").textContent = e.message; }); };
        });
      };
      $("#pwf").onsubmit = function (e) {
        e.preventDefault(); var b = $("#pwf button");
        busy(b, function () { return postj("/auth/password", { current: $("#pc").value, next: $("#pn").value }); }).then(function () { toast("Password updated"); $("#pc").value = $("#pn").value = ""; }, function (er) { $("#pwf .err").textContent = er.message; });
      };
    });
  };

  boot();
})();
