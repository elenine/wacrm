/* wacrm multi-number wireframes — shared behaviour. Vanilla JS, no dependencies, works on file://. */
(function () {
  var SCREENS = [
    ["01-sidebar-switcher.html", "01 Sidebar switcher"],
    ["02-inbox.html", "02 Inbox"],
    ["03-numbers-list.html", "03 Numbers list"],
    ["04-add-number-wizard.html", "04 Add number"],
    ["05-number-settings.html", "05 Number settings"],
    ["06-team-members.html", "06 Team members"],
    ["07-add-user.html", "07 Add user"],
    ["08-flows-automations.html", "08 Flows & automations"],
    ["09-broadcasts-templates.html", "09 Broadcasts & templates"],
    ["10-dashboard-notifications.html", "10 Dashboard & notifications"],
    ["11-ai-agent-per-number.html", "11 AI per number"],
    ["12-restricted-user-states.html", "12 Restricted states"]
  ];
  var NUMBERS = {
    sales:   { name: "Sales",        phone: "+94 77 123 4567", cls: "c-sales",   unread: 5 },
    support: { name: "Support",      phone: "+94 71 555 0101", cls: "c-support", unread: 3 },
    kandy:   { name: "Kandy Branch", phone: "+94 81 222 3344", cls: "c-kandy",   unread: 2 }
  };
  var USERS = {
    admin:  { name: "Nimal Perera",     init: "NP", role: "owner",  roleLabel: "Owner", access: { sales: "owner", support: "owner", kandy: "owner" }, scope: "all" },
    agent:  { name: "Kasun Silva",      init: "KS", role: "agent",  roleLabel: "Member", access: { sales: "agent" }, scope: "sales" },
    viewer: { name: "Dilani Jayasinghe", init: "DJ", role: "viewer", roleLabel: "Member", access: { support: "viewer", kandy: "viewer" }, scope: "all" }
  };
  var NAV = [
    ["Dashboard", "▦", "10-dashboard-notifications.html", "dashboard"],
    ["Inbox", "✉", "02-inbox.html", "inbox"],
    ["Notifications", "🔔", "10-dashboard-notifications.html#notifications", "notifications"],
    ["Contacts", "👥", "#", "contacts"],
    ["Pipelines", "⑂", "#", "pipelines"],
    ["Broadcasts", "📡", "09-broadcasts-templates.html", "broadcasts"],
    ["Automations", "⚡", "08-flows-automations.html#automations", "automations"],
    ["Flows", "⛓", "08-flows-automations.html", "flows"],
    ["AI Agents", "🤖", "11-ai-agent-per-number.html", "ai"]
  ];
  var WF = (window.WF = { view: "admin", scope: "all" });
  WF.users = USERS; WF.numbers = NUMBERS;
  WF.allowed = function () { return Object.keys(USERS[WF.view].access); };

  function el(html) { var d = document.createElement("div"); d.innerHTML = html.trim(); return d.firstChild; }
  function esc(s) { return String(s); }
  function chip(role) { var l = { owner: "Owner", admin: "Admin", manager: "Manager", agent: "Agent", viewer: "Viewer" }[role]; return '<span class="chip ' + role + '">' + l + "</span>"; }
  WF.chip = chip;

  /* ---------- wireframe bar ---------- */
  function renderBar() {
    var host = document.getElementById("wfbar");
    if (!host) return;
    var file = location.pathname.split("/").pop();
    var i = SCREENS.findIndex(function (s) { return s[0] === file; });
    var prev = i > 0 ? SCREENS[i - 1] : null, next = i >= 0 && i < SCREENS.length - 1 ? SCREENS[i + 1] : null;
    var h = '<div class="wfbar"><a href="index.html">← Index</a><span class="title">' + esc(document.body.dataset.title || document.title) + "</span>";
    h += prev ? '<a href="' + prev[0] + '">‹ ' + prev[1] + "</a>" : "";
    h += next ? '<a href="' + next[0] + '">' + next[1] + " ›</a>" : "";
    h += '<span class="sp"></span>';
    if (document.body.dataset.viewas !== "none") {
      h += '<div class="viewas"><span class="dim">View as:</span>' +
        '<button data-viewas-btn="admin">Admin — Nimal Perera</button>' +
        '<button data-viewas-btn="agent">Agent on Sales — Kasun</button>' +
        '<button data-viewas-btn="viewer">Viewer on Support + Kandy — Dilani</button></div>';
    }
    h += "</div>";
    host.innerHTML = h;
  }

  /* ---------- sidebar ---------- */
  function numBadge(k, withPhone) {
    var n = NUMBERS[k];
    return '<span class="badge ' + k + '"><span class="nbdot ' + n.cls + '"></span>' + n.name + (withPhone ? " · " + n.phone : "") + "</span>";
  }
  WF.numBadge = numBadge;

  function renderSidebar(host) {
    var view = host.dataset.view || WF.view;
    var u = USERS[view];
    var keys = Object.keys(u.access);
    var scope = host.dataset.fixedScope || (host.dataset.view ? u.scope : WF.scope);
    if (scope !== "all" && keys.indexOf(scope) < 0) scope = keys.length > 1 ? "all" : keys[0];
    var active = host.dataset.active || "";
    var open = host.dataset.open === "1";
    var totalUnread = keys.reduce(function (a, k) { return a + NUMBERS[k].unread; }, 0);

    var cur;
    if (keys.length === 0) {
      cur = '<span class="avatar sm">–</span><span class="meta"><b>No numbers</b><span>Ask your admin</span></span>';
    } else if (scope === "all") {
      cur = '<span class="nbdot lg c-all"></span><span class="meta"><b>All my numbers (' + keys.length + ')</b><span>' + totalUnread + " unread</span></span>";
    } else {
      var n = NUMBERS[scope];
      cur = '<span class="nbdot lg ' + n.cls + '">' + n.name[0] + '</span><span class="meta"><b>' + n.name + "</b><span>" + n.phone + "</span></span>" + chip(u.access[scope]);
    }
    var single = keys.length <= 1;
    var menu = "";
    if (!single) {
      menu += '<div class="menu' + (open ? "" : " hidden") + '" data-menu>';
      menu += '<div class="menu-h mh">Viewing</div>';
      menu += '<div class="mi' + (scope === "all" ? " sel" : "") + '" data-scope="all"><span class="nbdot lg c-all"></span><span class="meta"><b>All my numbers (' + keys.length + ')</b><span>Combined inbox, flows & stats</span></span><span class="count">' + totalUnread + "</span></div><hr>";
      menu += '<div class="mh">My numbers</div>';
      keys.forEach(function (k) {
        var nn = NUMBERS[k];
        menu += '<div class="mi' + (scope === k ? " sel" : "") + '" data-scope="' + k + '"><span class="nbdot lg ' + nn.cls + '">' + nn.name[0] + '</span><span class="meta"><b>' + nn.name + "</b><span>" + nn.phone + "</span></span>" + chip(u.access[k]) + '<span class="count">' + nn.unread + "</span></div>";
      });
      if (view === "admin") menu += '<hr><a class="mi" href="03-numbers-list.html"><span class="meta"><b>⚙ Manage numbers</b><span>Add, edit or remove numbers</span></span></a>';
      menu += "</div>";
    }
    var nav = NAV.map(function (n) {
      var dot = n[3] === "inbox" && totalUnread && active !== "inbox" ? '<span class="dot-unread"></span>' : "";
      var beta = n[3] === "flows" ? ' <span class="chip beta">Beta</span>' : "";
      return '<a href="' + n[2] + '" class="' + (active === n[3] ? "active" : "") + '"><span class="ic">' + n[1] + "</span><span>" + n[0] + "</span>" + beta + dot + "</a>";
    }).join("");
    host.className = "sidebar";
    host.innerHTML =
      '<div class="sb-logo"><i>💬</i><span>wacrm</span></div>' +
      '<div class="switcher-wrap" data-sw><button class="switcher' + (single ? " static" : "") + '" ' + (single ? "" : 'data-sw-toggle="1"') + ">" + cur + (single ? "" : '<span class="dim">⌄</span>') + "</button>" + menu + "</div>" +
      '<div class="sb-nav" style="margin-top:6px">' + nav + '<div class="sb-sep"></div><a href="03-numbers-list.html" class="' + (active === "settings" ? "active" : "") + '"><span class="ic">⚙</span><span>Settings</span></a></div>' +
      '<div class="sb-foot"><span class="avatar">' + u.init + '</span><div class="grow"><div style="font-weight:600;font-size:12.5px">' + u.name + '</div><div class="xs dim">' + (view === "admin" ? "Owner · all numbers" : keys.map(function (k) { return NUMBERS[k].name + " · " + u.access[k]; }).join(", ")) + "</div></div></div>";
    host.dataset.scopeNow = scope;
  }
  function renderSidebars() {
    document.querySelectorAll("[data-sidebar]").forEach(renderSidebar);
    applyScope();
  }

  /* ---------- scope filtering on [data-num] rows ---------- */
  function applyScope() {
    var u = USERS[WF.view], keys = Object.keys(u.access);
    var scope = WF.scope;
    if (scope !== "all" && keys.indexOf(scope) < 0) scope = keys.length > 1 ? "all" : keys[0] || "none";
    document.querySelectorAll("[data-num]").forEach(function (r) {
      if (r.closest("[data-noscope]")) return;
      var authOnly = !!r.closest("[data-auth-only]");
      var ok = keys.indexOf(r.dataset.num) >= 0 && (authOnly || scope === "all" || r.dataset.num === scope);
      if (r.dataset.num === "all") ok = true;
      r.classList.toggle("hidden", !ok);
    });
    document.querySelectorAll("[data-scope-label]").forEach(function (e) {
      e.textContent = scope === "all" ? "All my numbers (" + keys.length + ")" : (NUMBERS[scope] ? NUMBERS[scope].name : "—");
    });
    document.dispatchEvent(new CustomEvent("wf:scope", { detail: scope }));
  }

  /* ---------- view-as ---------- */
  function setView(v) {
    WF.view = v;
    WF.scope = USERS[v].scope;
    document.body.classList.remove("viewas-admin", "viewas-agent", "viewas-viewer");
    document.body.classList.add("viewas-" + v);
    document.querySelectorAll("[data-viewas-btn]").forEach(function (b) { b.classList.toggle("on", b.dataset.viewasBtn === v); });
    try { sessionStorage.setItem("wf-view", v); } catch (e) {}
    renderSidebars();
    document.dispatchEvent(new CustomEvent("wf:view", { detail: v }));
  }

  /* ---------- events ---------- */
  document.addEventListener("click", function (e) {
    var t = e.target;
    var vb = t.closest("[data-viewas-btn]"); if (vb) { setView(vb.dataset.viewasBtn); return; }

    var swT = t.closest("[data-sw-toggle]");
    if (swT) { var m = swT.parentNode.querySelector("[data-menu]"); var was = m.classList.contains("hidden"); closeMenus(); m.classList.toggle("hidden", !was); return; }
    var sc = t.closest("[data-scope]");
    if (sc) { var host = sc.closest("[data-sidebar]"); WF.scope = sc.dataset.scope; if (host.dataset.view || host.dataset.fixedScope) { host.dataset.fixedScope = sc.dataset.scope; host.dataset.open = "0"; } renderSidebars(); return; }

    var tg = t.closest("[data-toggle]");
    if (tg) { e.preventDefault(); var target = document.getElementById(tg.dataset.toggle); if (target) { var willOpen = target.classList.contains("hidden"); if (target.classList.contains("menu")) closeMenus(); target.classList.toggle("hidden", !willOpen); } return; }
    var cl = t.closest("[data-close]");
    if (cl) { var c = document.getElementById(cl.dataset.close); if (c) c.classList.add("hidden"); return; }
    var op = t.closest("[data-open]");
    if (op && !op.matches("[data-sidebar]")) { var o = document.getElementById(op.dataset.open); if (o) o.classList.remove("hidden"); return; }

    var tab = t.closest("[data-tab]");
    if (tab) {
      var grp = tab.closest("[data-tabs]").dataset.tabs;
      tab.closest("[data-tabs]").querySelectorAll("[data-tab]").forEach(function (b) { b.classList.toggle("on", b === tab); });
      document.querySelectorAll('.panel[data-group="' + grp + '"]').forEach(function (p) { p.classList.toggle("on", p.id === tab.dataset.tab); });
      return;
    }
    var seg = t.closest(".seg span"); if (seg) { seg.parentNode.querySelectorAll("span").forEach(function (s) { s.classList.toggle("on", s === seg); }); return; }
    var tgl = t.closest(".toggle"); if (tgl) { tgl.classList.toggle("on"); return; }
    var sw = t.closest(".swatch"); if (sw) { sw.parentNode.querySelectorAll(".swatch").forEach(function (s) { s.classList.toggle("sel", s === sw); }); return; }
    var cp = t.closest("[data-copy]"); if (cp) { var old = cp.textContent; cp.textContent = "Copied ✓"; setTimeout(function () { cp.textContent = old; }, 1200); return; }

    var next = t.closest("[data-step-next]"), prev = t.closest("[data-step-prev]"), go = t.closest("[data-step-go]");
    if (next || prev || go) {
      var cur = Number(document.body.dataset.step || 1);
      var to = go ? Number(go.dataset.stepGo) : next ? cur + 1 : cur - 1;
      setStep(to); return;
    }
    if (!t.closest(".menu")) closeMenus();
  });
  function closeMenus() { document.querySelectorAll(".menu:not(.hidden)").forEach(function (m) { if (!m.dataset.pinned) m.classList.add("hidden"); }); }
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") { closeMenus(); document.querySelectorAll(".overlay:not([data-pinned]), .drawer:not([data-pinned])").forEach(function (o) { o.classList.add("hidden"); }); }
  });
  function setStep(n) {
    var panels = document.querySelectorAll("[data-step-panel]");
    n = Math.max(1, Math.min(panels.length, n));
    document.body.dataset.step = n;
    panels.forEach(function (p) { p.classList.toggle("hidden", Number(p.dataset.stepPanel) !== n); });
    document.querySelectorAll(".stepper .st").forEach(function (s) {
      var k = Number(s.dataset.st); s.classList.toggle("on", k === n); s.classList.toggle("done", k < n);
    });
  }
  WF.setStep = setStep;

  document.addEventListener("DOMContentLoaded", function () {
    renderBar();
    var v = document.body.dataset.defaultView || "admin";
    try { var sv = sessionStorage.getItem("wf-view"); if (sv && USERS[sv] && !document.body.dataset.lockView) v = sv; } catch (e) {}
    if (document.body.dataset.viewas === "none") v = document.body.dataset.defaultView || "admin";
    setView(v);
    if (document.querySelector("[data-step-panel]")) setStep(Number(document.body.dataset.step || 1));
    var h = location.hash.replace("#", "");
    if (h) { var tb = document.querySelector('[data-tab="' + h + '"]'); if (tb) tb.click(); }
  });
})();
