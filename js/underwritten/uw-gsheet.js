/**
 * The market's Google Sheet ("<Market> Underwriting Iqbal", underwriting/gsheet.json): the source
 * of every underwritten target. One numbered tab per target, a Template tab, a Main_Sheet index.
 *
 *  Sheet -> page: scripts/sync_gsheet.py downloads every tab as CSV and rebuilds the page, so each
 *    card's Sheet tab shows its Google tab cell for cell, and links straight to it (gid).
 *  Page -> sheet: "Create tab in Google Sheet" duplicates the Template tab and writes this page's
 *    input cells into it (UWCsv.sheetCells: the same cells, in the same places, as the page's Sheet
 *    tab and Download UW CSV), and adds the tab's Main_Sheet row; "Update tab" writes them again.
 *    The tab's own formulas do every total and return. Writing goes through the UW Sheets bridge
 *    (underwriting/apps_script/Code.gs, a web app deployed once); its URL and passphrase are kept
 *    in this browser only ("Connect").
 */
/* global UWCsv */
(function () {
  const UW = window.UW, E = UW.esc;
  const G = (UW.gs = {});
  const BR_KEY = "flagstaffUW.gsBridge";
  const cfg = () => UW.data.uw.gsheet;
  const today = () => new Date().toISOString().slice(0, 10);

  G.on = () => !!cfg();
  G.url = (gid) => cfg().url + (gid != null ? "#gid=" + gid : "");
  // The Google tab behind a card's scenario: the synced tab for an underwritten target, the tab
  // created from this page for a new listing; null when there is none yet.
  G.tabOf = function (p, v) {
    if (!G.on()) return null;
    if (p.kind === "underwritten") return v.base && v.base.tab ? { tab: v.base.tab, gid: v.base.gid } : null;
    return (p.listing && p.listing.gsheet) || null;
  };
  G.bridge = function () {
    let s = {};
    try { s = JSON.parse(localStorage.getItem(BR_KEY) || "{}"); } catch (e) { /* storage blocked */ }
    return { url: s.url || (cfg() && cfg().bridgeUrl) || "", key: s.key || "" };
  };
  const connected = () => { const b = G.bridge(); return !!(b.url && b.key); };
  const edited = (v) => !!(v.edited && (v.edited.inputs || v.edited.notes || v.edited.comps));

  // ---------------------------------------------------------------------------
  // Markup
  // ---------------------------------------------------------------------------
  G.link = function (p, v, cls) {
    const t = G.tabOf(p, v);
    return t && t.gid != null ? '<a class="' + (cls || "uw-btn uw-btn--small uw-btn--ghost") + '" href="' + E(G.url(t.gid)) + '" target="_blank" rel="noopener">Open tab ' + E(t.tab) + " in Google Sheets ↗</a>" : "";
  };
  G.actionsHtml = function (p, v) {
    if (!G.on()) return "";
    const t = G.tabOf(p, v);
    if (t) return G.link(p, v) + (p.kind !== "underwritten" || edited(v) ? '<button type="button" class="uw-btn uw-btn--small" data-act="gs-push" title="Writes this page’s input cells (price, financing, setup, OPEX, revenue cases, notes, comps) into tab ' + E(t.tab) + '">Update tab ' + E(t.tab) + " from this page</button>" : "");
    return p.kind !== "underwritten" ? '<button type="button" class="uw-btn uw-btn--small" data-act="gs-create" title="Makes a copy of the Template tab in ' + E(cfg().title) + ' and fills it with this listing">Create tab in Google Sheet</button>' : "";
  };
  G.barHtml = function () {
    if (!G.on()) return "";
    const c = cfg(), n = Object.keys(c.tabs).filter((k) => k !== "Main_Sheet" && k !== c.templateTab).length;
    return '<div class="uw-gsbar"><span class="uw-gsbar__k">Google Sheet</span>' +
      '<a href="' + E(G.url(c.mainGid != null ? c.mainGid : null)) + '" target="_blank" rel="noopener"><strong>' + E(c.title) + "</strong> ↗</a>" +
      (c.templateGid != null ? '<a href="' + E(G.url(c.templateGid)) + '" target="_blank" rel="noopener">Template tab ↗</a>' : "") +
      '<span class="muted">' + n + " property tab" + (n === 1 ? "" : "s") + (c.synced ? " · page synced from it " + E(c.synced) : "") + "</span>" +
      '<button type="button" class="uw-linkbtn" data-gs="connect">' + (connected() ? "Connected to the sheet ✓" : "Connect this page to the sheet") + "</button></div>";
  };

  // ---------------------------------------------------------------------------
  // Page -> sheet
  // ---------------------------------------------------------------------------
  G.cells = async function (p, v) {
    const isUW = p.kind === "underwritten";
    const text = await UW.sourceCsv(isUW ? v.file : UW.data.uw.templateFile);
    const model = Object.assign({}, UW.clone(v.inputs), { notes: v.notes, url: isUW ? v.url : p.url, comps: v.comps });
    // The size-driven OPEX lines and the cleaning cost and turns are formulas on the Template (over its OPEX
    // Defaults tab, from Bedrooms / Sq Ft). One that still holds the default for this size is left to its formula;
    // one typed over here is sent with `true`, which lets the bridge write it over the formula, as typing would.
    return UWCsv.sheetCells(text, model).map(([a, val, key]) => {
      if (key == null) return [a, val];
      const sized = key === "cleaningCost" || key === "cleaningTurns" || UWRules.isSizeLine(key);
      return sized && !UWRules.followsSize(v.inputs, key, val) ? [a, val, true] : [a, val];
    });
  };
  async function send(req, busy) {
    if (!connected() && !(await G.connect())) return null;
    const b = G.bridge();
    if (busy) UW.toast(busy);
    let r;
    try {
      r = await fetch(b.url, { method: "POST", body: JSON.stringify(Object.assign({ key: b.key, spreadsheetId: cfg().id }, req)) });
    } catch (e) {
      throw new Error("the bridge didn’t answer (" + e.message + "). Check its URL under Connect.");
    }
    let js;
    try { js = await r.json(); } catch (e) { throw new Error("the bridge answered with something other than JSON. Is it deployed as a web app for “Anyone”?"); }
    if (!js.ok) throw new Error(js.error || "the bridge refused");
    return js;
  }
  // The next free tab number: one more than the highest numbered tab in the sheet or made from this page.
  function nextTab() {
    const names = Object.keys(cfg().tabs).concat(UW.properties().map((p) => p.listing && p.listing.gsheet && p.listing.gsheet.tab).filter(Boolean));
    const nums = names.filter((n) => /^\d+$/.test(n)).map(Number);
    return String(nums.length ? Math.max(...nums) + 1 : cfg().firstTab || 101);
  }
  G.create = async function (pid) {
    const p = UW.property(pid), v = UW.activeVersion(p);
    if (G.tabOf(p, v)) return G.push(pid);
    const pick = await UW.choose("Create a tab in " + cfg().title,
      '<p>Makes a copy of the <b>Template</b> tab, fills its input cells with this listing (as its Sheet tab shows it) and adds it to Main_Sheet. The tab’s own formulas do the totals and returns.</p>' +
      '<div class="uw-field"><label for="gs-tab">Tab name</label><input id="gs-tab" type="text" inputmode="numeric" value="' + E(nextTab()) + '"></div>' +
      '<p class="uw-hint">' + E(p.address) + " · " + v.comps.length + " comp" + (v.comps.length === 1 ? "" : "s") + "</p>",
      [{ value: "go", label: "Create tab", primary: true }, { value: "cancel", label: "Cancel" }]);
    if (pick !== "go") return;
    const tab = (document.getElementById("gs-tab").value || "").trim();
    if (!/^\d+( \(\d+\))?$/.test(tab)) { UW.toast("Tab names are numbers, like " + nextTab(), "warn"); return; }
    try {
      const js = await send({ action: "create", tab, address: p.address, url: p.url, cells: await G.cells(p, v) }, "Creating tab " + tab + " in " + cfg().title + "…");
      if (!js) return;
      UW.updateListing(p.id, { gsheet: { tab: js.tab, gid: js.gid, pushed: today() } });
      UW.cardsApi.renderCard(p.id);
      UW.toast("Tab " + js.tab + " created in " + cfg().title + ". Run scripts/sync_gsheet.py to make it an underwritten target here.", "", { label: "Open", fn: () => window.open(G.url(js.gid), "_blank", "noopener") });
    } catch (e) {
      UW.toast("Tab not created: " + e.message, "warn");
    }
  };
  G.push = async function (pid, label) {
    const p = UW.property(pid), v = label ? p.versions.find((x) => x.label === label) : UW.activeVersion(p), t = G.tabOf(p, v);
    if (!t) return;
    const pick = await UW.choose("Update tab " + t.tab + " from this page?",
      "<p>The input cells of tab <b>" + E(t.tab) + "</b> (price, down payment, rate, closing, setup list, OPEX, cleaning, revenue cases, notes, the 15 comp rows) get this page’s values. Formulas and everything else in the tab stay as they are.</p>",
      [{ value: "go", label: "Update tab " + t.tab, primary: true }, { value: "cancel", label: "Cancel" }]);
    if (pick !== "go") return;
    try {
      const js = await send({ action: "update", tab: t.tab, cells: await G.cells(p, v) }, "Updating tab " + t.tab + "…");
      if (!js) return;
      if (p.kind !== "underwritten") UW.updateListing(p.id, { gsheet: Object.assign({}, t, { pushed: today() }) });
      UW.toast("Tab " + t.tab + " updated." + (p.kind === "underwritten" ? " Run scripts/sync_gsheet.py to bring the page back in line with the sheet." : ""), "", { label: "Open", fn: () => window.open(G.url(t.gid), "_blank", "noopener") });
    } catch (e) {
      UW.toast("Tab not updated: " + e.message, "warn");
    }
  };

  // The bridge's URL and passphrase, kept in this browser only. Resolves true once saved and answering.
  G.connect = async function () {
    const b = G.bridge();
    const pick = await UW.choose("Connect this page to " + cfg().title,
      "<p>Creating and updating tabs goes through a small Google Apps Script web app that runs as you (set up once: " +
      '<a href="underwriting/apps_script/Code.gs" target="_blank" rel="noopener">Code.gs</a>, steps at the top of the file). Paste its web app URL and the passphrase you set as <code>UW_KEY</code>. Both stay in this browser.</p>' +
      '<div class="uw-field"><label for="gs-url">Web app URL</label><input id="gs-url" type="url" placeholder="https://script.google.com/macros/s/…/exec" value="' + E(b.url) + '"></div>' +
      '<div class="uw-field"><label for="gs-key">Passphrase (UW_KEY)</label><input id="gs-key" type="password" autocomplete="off" value="' + E(b.key) + '"></div>',
      [{ value: "save", label: "Test and save", primary: true }, { value: "forget", label: "Forget", danger: true }, { value: "cancel", label: "Cancel" }]);
    if (pick === "forget") { try { localStorage.removeItem(BR_KEY); } catch (e) { /* nothing saved */ } G.renderBar(); UW.toast("Forgotten in this browser"); return false; }
    if (pick !== "save") return false;
    const url = (document.getElementById("gs-url").value || "").trim(), key = document.getElementById("gs-key").value || "";
    if (!/^https:\/\/script\.google(usercontent)?\.com\/.+/.test(url) || !key) { UW.toast("Paste the web app URL (script.google.com/…/exec) and the passphrase", "warn"); return false; }
    try {
      const r = await fetch(url, { method: "POST", body: JSON.stringify({ action: "ping", key, spreadsheetId: cfg().id }) });
      const js = await r.json();
      if (!js.ok) throw new Error(js.error);
      try { localStorage.setItem(BR_KEY, JSON.stringify({ url, key })); } catch (e) { UW.toast("Connected, but this browser can’t keep it (storage blocked)", "warn"); }
      G.renderBar();
      UW.toast("Connected to " + js.title);
      return true;
    } catch (e) {
      UW.toast("Not connected: " + e.message, "warn");
      return false;
    }
  };

  G.renderBar = function () {
    const host = document.getElementById("uw-gsheet");
    if (host) host.innerHTML = G.barHtml();
  };
  // "Open Google Sheet" button at the top, in the page header's nav: the workbook (Main_Sheet) in a new tab.
  G.headerButton = function () {
    const nav = document.querySelector(".site-nav");
    if (!nav || !G.on() || nav.querySelector(".uw-gsbtn")) return;
    const a = document.createElement("a");
    a.className = "uw-gsbtn";
    a.href = cfg().mainGid != null ? G.url(cfg().mainGid) : cfg().url;
    a.target = "_blank"; a.rel = "noopener";
    a.title = "Open " + cfg().title + " in Google Sheets";
    a.innerHTML = '<span aria-hidden="true">▦</span> Open Google Sheet <span aria-hidden="true">↗</span>';
    nav.appendChild(a);
  };
  G.init = function () {
    G.renderBar();
    G.headerButton();
    document.addEventListener("click", (e) => { const b = e.target.closest("[data-gs='connect']"); if (b) G.connect(); });
  };
})();
