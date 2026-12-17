/**
 * Rules shared by the page and the Node tests (window.UWRules / require):
 *  - comp audit classes. Comps are only Airbnb listings in the workbook's
 *    Cleaned_Data sheet (entire homes). Zillow listings are acquisition
 *    targets and never comps; a Zillow URL in a comp table is an error.
 *  - the auto-filled comp note, built from workbook data only, tagged with the
 *    matching mode ([Location match] / [Amenity match] / [Location + Amenity match]);
 *  - comp rows built from a listing (the one path every copy and add uses), and
 *    the comp-set rules (no duplicates, retag on re-add, 15 rows, append distance);
 *  - Analyst Notes parsing, including the target (after-conversion) bedrooms;
 *  - the target profile (bedrooms / baths / sleeps and 10 amenity flags, each
 *    with its source: a setup line item, the notes or a default);
 *  - the two matching modes: by location (distance within the same zone,
 *    here the area, and the same setting) and by amenities (the whole market ranked best to worst, nothing excluded,
 *    in strict priority: bedrooms, sleeps, pool, then the other flags as
 *    Must / Prefer / Ignore; never a blended score).
 * The build (scripts/build_underwritten.py) classifies the sheets' rows with
 * the same rules; tests/test_underwritten.mjs checks the two agree.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.UWRules = factory();
})(typeof self !== "undefined" ? self : this, function () {
  const SHEET_FLAGS = ["hot_tub", "pool", "game_room", "pickleball", "mini_golf", "sauna", "playground", "waterfront"];
  // Every flag a sheet's comp table can carry (either header layout), so a row fits any target's sheet.
  const ROW_FLAGS = SHEET_FLAGS.concat(["fire_pit", "outdoor_dining_area", "pack_n_play_travel_crib"]);
  const FLAG_LABEL = { hot_tub: "Hot tub", pool: "Pool", game_room: "Game room", pickleball: "Pickleball", mini_golf: "Mini golf", sauna: "Sauna", playground: "Playground", waterfront: "Waterfront" };
  const CLASSES = {
    usable: { label: "Usable", valid: true, short: "usable" },
    possibly: { label: "Usable, possibly good", valid: true, short: "possibly good" },
    excluded: { label: "Excluded for data quality", valid: false, short: "Not Good Data" },
    never: { label: "Never scored", valid: false, short: "never scored" },
    room: { label: "Not an entire home", valid: false, short: "not an entire home" },
    removed: { label: "In Removed_Listings", valid: false, short: "in Removed_Listings" },
    missing: { label: "Not in any workbook", valid: false, short: "not in any workbook" },
    badurl: { label: "Not a valid Airbnb URL", valid: false, short: "not a valid URL" },
    zillow: { label: "Zillow URL in a comp table", valid: false, short: "Zillow URL" },
  };
  const ROOM_RE = /airbnb\.[a-z.]+\/rooms\/(?:plus\/)?(\d+)/i;
  const roomId = (url) => { const m = String(url || "").match(ROOM_RE); return m ? m[1] : null; };
  const isZillow = (url) => /(^|[/.@])zillow\.com/i.test(String(url || ""));
  const round2 = (v) => Math.round(v * 100) / 100;
  const num = (v) => (v == null || isNaN(v) ? "—" : String(Math.round(v * 100) / 100));

  function valueChanges(c, cur) {
    const ch = [];
    const cmp = (field, label, old, neu, tol, fmt) => { if (old == null || neu == null || Math.abs(old - neu) > tol) ch.push({ field, label, sheet: old, current: neu, fmt }); };
    cmp("revenue", "Revenue", c.revenue, cur.revenue, 0.51, "money");
    cmp("bedrooms", "Bedrooms", c.bedrooms, cur.bedrooms, 0.01, "num");
    cmp("sleeps", "Sleeps", c.sleeps, cur.sleeps, 0.01, "num");
    cmp("adr", "ADR", c.adr, round2(cur.adr), 0.006, "money2");
    // Several sheets typed occupancy to one decimal (57.9 for 57.93): within 0.05 points is the same value.
    cmp("occupancy", "Occupancy", c.occupancy == null ? null : round2(c.occupancy * 100), round2(cur.occ * 100), 0.051, "pctpts");
    Object.keys(c.flags || {}).forEach((f) => cmp("HAS_" + f, "HAS_" + f, c.flags[f] ? 1 : 0, cur.flagSet.has(f) ? 1 : 0, 0, "flag"));
    return ch;
  }

  /**
   * Exactly one class per comp row.
   * ctx: { byId: Map(id -> listing in comps.json, i.e. Cleaned_Data entire homes),
   *        index: {id: {cls, reason}} from the build, badUrls: {cell text: {reason, candidates}} }
   */
  function classify(c, ctx) {
    const url = String(c.url || "").trim();
    const make = (cls, extra) => Object.assign({ cls, label: CLASSES[cls].label, valid: CLASSES[cls].valid, reason: "", id: null, changes: [],
      bigRevenue: false, bedroomsChanged: false, revenueChangePct: null, current: null }, extra || {});
    if (isZillow(url)) return make("zillow", { reason: "A Zillow listing is an acquisition target, never a comp" });
    const id = roomId(url);
    if (!id) {
      const b = (ctx.badUrls || {})[url];
      return make("badurl", { reason: b ? b.reason : url ? "The cell holds text, not an airbnb.com/rooms/ link" : "The cell is empty", candidates: b ? b.candidates : [] });
    }
    const cur = ctx.byId.get(id);
    if (cur) {
      const changes = valueChanges(c, cur);
      const pct = c.revenue ? (cur.revenue - c.revenue) / c.revenue : null;
      return make(cur.quality === "Good" ? "usable" : "possibly", { id, reason: cur.quality === "Good" ? "Good Data" : "Possibly Good Data", changes, current: cur,
        revenueChangePct: pct == null ? null : Math.round(pct * 1000) / 10, bigRevenue: pct != null && Math.abs(pct) > 0.15,
        bedroomsChanged: c.bedrooms != null && Math.abs(cur.bedrooms - c.bedrooms) > 0.01 });
    }
    const ix = (ctx.index || {})[id];
    if (ix && CLASSES[ix.cls] && !CLASSES[ix.cls].valid) return make(ix.cls, { id, reason: ix.reason, title: ix.title, appearsIn: ix.appearsIn || [] });
    return make("missing", { id, reason: "Not among the entire homes in the current workbook's Cleaned_Data" });
  }

  // The comp picker (map, lists, add-to-set) only ever offers Cleaned_Data entire homes.
  const canPick = (id, byId) => !!id && byId.has(String(id));

  function miles(lat1, lng1, lat2, lng2) {
    const R = 3958.8, rad = Math.PI / 180;
    const a = Math.sin(((lat2 - lat1) * rad) / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lng2 - lng1) * rad) / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }

  const TAG = { location: "[Location match]", amenity: "[Amenity match]", both: "[Location + Amenity match]" };
  const TAG_RE = /^\[(?:Location \+ Amenity|Location|Amenity) match\]\s*/;
  function amenityWords(f) {
    const am = [];
    if (f.has("pool")) am.push(f.has("pool_heater") ? "heated pool" : "pool");
    [["hot_tub", "hot tub"], ["game_room", "game room"], ["pickleball", "pickleball"], ["mini_golf", "mini golf"], ["sauna", "sauna"], ["playground", "playground"]]
      .forEach(([k, t]) => { if (f.has(k)) am.push(t); });
    return am;
  }
  /**
   * Workbook data only:
   *   "[Location match] 0.8 mi from 123 Example Rd · 4BR/3BA · sleeps 12 · hot tub + game room · In the city · East Flagstaff"
   *   "[Amenity match] 6.1 mi from … · 4BR/3BA · sleeps 12 · hot tub · 2 of 2 preferred · Outside the city · Fort Valley"
   * No target: no tag and no distance (there is nothing it was matched against).
   */
  function autoNote(l, areaName, target, mode, info) {
    const f = l.flagSet || new Set(l.flags || []);
    const parts = [];
    if (target && target.lat != null) parts.push(Math.max(0.1, Math.round(miles(target.lat, target.lng, l.lat, l.lng) * 10) / 10).toFixed(1) + " mi from " + target.street);
    parts.push((l.bedrooms === 0 ? "Studio" : num(l.bedrooms) + "BR") + "/" + num(l.baths) + "BA", "sleeps " + num(l.sleeps));
    const am = amenityWords(f);
    if (am.length) parts.push(am.join(" + "));
    if (mode === "amenity" && info && info.prefTotal != null) parts.push(info.prefMatched + " of " + info.prefTotal + " preferred");
    parts.push(l.loc);
    if (areaName) parts.push(areaName);
    const tag = target && TAG[mode] ? TAG[mode] + " " : "";
    return tag + parts.join(" · ");
  }
  const retag = (notes, mode) => TAG[mode] + " " + String(notes || "").replace(TAG_RE, "");

  /** The comp row a listing becomes, in the sheet's units (every copy and add path goes through here). */
  function rowFromListing(l, notes, match) {
    const f = l.flagSet || new Set(l.flags || []);
    const row = { url: l.url, id: l.id, revenue: l.revenue, bedrooms: l.bedrooms, sleeps: l.sleeps, adr: round2(l.adr), occupancy: Math.round(l.occ * 10000) / 10000,
      flags: Object.fromEntries(ROW_FLAGS.map((k) => [k, f.has(k) ? 1 : 0])), notes: notes || "" };
    if (match) row.match = match;
    return row;
  }

  /**
   * Add a listing to a comp set (rows = the set as it is). Never duplicates a row:
   * a comp added from the other mode becomes "both" and its tag changes to
   * [Location + Amenity match]; rows from the sheet keep their notes. 15 rows at most.
   * ctx: { byId, mode: "location" | "amenity", note: (listing) => text }
   */
  function addToSet(rows, l, ctx) {
    if (!canPick(l.id, ctx.byId)) return { rows, result: "invalid" };
    const i = rows.findIndex((r) => (r.id || roomId(r.url)) === l.id);
    if (i >= 0) {
      const r = rows[i], m = r.match;
      if ((m === "location" && ctx.mode === "amenity") || (m === "amenity" && ctx.mode === "location")) {
        const out = rows.slice();
        out[i] = Object.assign({}, r, { match: "both", notes: retag(r.notes, "both") });
        return { rows: out, result: "both" };
      }
      return { rows, result: "duplicate" };
    }
    if (rows.length >= 15) return { rows, result: "full" };
    return { rows: rows.concat([rowFromListing(l, ctx.note(l), ctx.mode)]), result: "added" };
  }
  // "Append distance to notes" (only when the user clicks it): sheet rows gain "· 0.8 mi from <target>".
  function appendDistance(rows, target, byId) {
    return rows.map((r) => {
      const l = byId.get(r.id || roomId(r.url));
      if (!l || !target || target.lat == null || (r.match && r.match !== "sheet") || / mi from /.test(r.notes || "")) return r;
      const d = Math.max(0.1, Math.round(miles(target.lat, target.lng, l.lat, l.lng) * 10) / 10).toFixed(1) + " mi from " + target.street;
      return Object.assign({}, r, { notes: (r.notes ? r.notes + " · " : "") + d });
    });
  }

  // ---------------------------------------------------------------------------
  // Target profile
  // ---------------------------------------------------------------------------
  const PROFILE_FLAGS = ["pool", "hot_tub", "game_room", "waterfront", "pickleball", "mini_golf", "sauna", "playground", "pool_heater", "fire_pit"];
  const AMENITY_ORDER = ["hot_tub", "game_room", "waterfront", "pickleball", "mini_golf", "sauna", "playground", "pool_heater", "fire_pit"];
  const MATCH_ONLY = ["pool_heater", "fire_pit"];  // help matching; never copied into the sheet
  const PROFILE_LABEL = Object.assign({}, FLAG_LABEL, { pool_heater: "Pool heater", fire_pit: "Fire pit" });
  // A setup line item (col E) means the amenity is being added. Only the item's own words
  // count, not its "(...)" asides or a trailing " - ..." remark: "Hot Tub (beside the pool)" is a
  // hot tub, not a pool; "PickleBall Court (with hoops), Mini Golf, ..." is pickleball and mini golf.
  const SETUP_RULES = [
    ["pool", /\b(?:in-?ground\s+|plunge\s+|new\s+)?pool\b(?!\s*(?:table|heater|maint|clean|service|spill))/i],
    ["hot_tub", /hot\s*tub|spill-?over|\bspa\b|jacuzzi/i],
    ["game_room", /game\s*room|gameroom|arcade|air\s*hockey|foosball/i],
    ["mini_golf", /mini\s*golf|putting\s*green/i],
    ["pickleball", /pickle\s*ball/i],
    ["pool_heater", /pool\s*heater|heated\s*pool/i],
    ["fire_pit", /fire\s*pit/i],
    ["playground", /play\s*ground|swing\s*set|play\s*set/i],
    ["sauna", /sauna/i],
    ["waterfront", /\bdock\b|boat\s*slip/i],
  ];
  // The notes mean the house already has it ("comes with pool, hot tub", "pool ... installed", "waterfront", "on the pond").
  const HAVE = "(?:comes with|existing|already has|already|includes|private|heated|has an?|has)";
  const noteRule = (word) => new RegExp("\\b" + HAVE + "\\b[^.\\n;]{0,30}?(" + word + ")|(" + word + ")[^.\\n;]{0,30}?\\b(?:installed|set ?up|already)\\b", "i");
  const NOTE_RULES = [
    ["pool", noteRule("\\bpool\\b(?!\\s*table)")],
    ["hot_tub", noteRule("hot\\s*tub|\\bspa\\b|jacuzzi")],
    ["game_room", noteRule("game\\s*room|arcade")],
    ["mini_golf", noteRule("mini\\s*golf")],
    ["pickleball", noteRule("pickle\\s*ball")],
    ["sauna", noteRule("sauna")],
    ["playground", noteRule("play\\s*ground")],
    ["fire_pit", noteRule("fire\\s*pit")],
    ["pool_heater", /heated pool|pool heater/i],
    ["waterfront", /waterfront|\bcanal\b|lake ?front|on the lake|bayou|bay ?front|on the bay|\bdock\b|boat slip|gulf[- ]?front|beachfront|oceanfront/i],
  ];
  const money0 = (v) => (v == null || isNaN(v) ? "" : " $" + Math.round(v).toLocaleString("en-US"));
  /**
   * The target as it will be run, read per scenario. Never sets a flag without a source:
   * setup line items first, then the notes, then (waterfront only) the position on the water; else 0.
   * Sleeps, when the notes don't state it, defaults to the median of Cleaned_Data homes with
   * the target's bedroom count, labelled "default: edit".
   */
  function profilePrefill(o) {
    const d = o.details || parseNotes(o.notes || "");
    const flags = {}, src = {};
    PROFILE_FLAGS.forEach((f) => { flags[f] = 0; src[f] = null; });
    (o.setup || []).forEach((it) => {
      const head = String(it.label || "").replace(/\([^()]*\)/g, " ").split(/[()]| - /)[0];
      SETUP_RULES.forEach(([f, re]) => { if (!flags[f] && re.test(head)) { flags[f] = 1; src[f] = "setup: " + String(it.label || "").trim() + money0(it.amount); } });
    });
    const notes = String(o.notes || "");
    NOTE_RULES.forEach(([f, re]) => {
      if (flags[f]) return;
      const m = notes.match(re);
      if (m) { flags[f] = 1; src[f] = "notes: " + m[0].trim().replace(/\s+/g, " ").slice(0, 60); }
    });
    if (!flags.waterfront && (o.loc === "Gulf-front" || o.loc === "Bay / lake")) { flags.waterfront = 1; src.waterfront = "location: " + o.loc; }
    PROFILE_FLAGS.forEach((f) => { if (!flags[f]) src[f] = "nothing mentions it"; });
    const beds = d.targetBeds, baths = d.targetBaths;
    const sleeps = o.sleeps != null ? o.sleeps : o.sleepsMedian ? o.sleepsMedian(beds) : null;
    return { asListed: { beds: d.beds, baths: d.baths }, beds, baths, sleeps, flags,
      src: Object.assign({ beds: d.targetFrom || "—", baths: d.baths != null ? "as listed" : "—", sleeps: o.sleeps != null ? "notes" : sleeps != null ? "default: edit (median sleeps of " + beds + "BR comps)" : "—" }, { flags: src }) };
  }
  /** Overlay manual edits ({beds, baths, sleeps, flags}) on the prefill; edited values say "manual". */
  function profileWith(pre, edit) {
    const out = JSON.parse(JSON.stringify(pre));
    if (!edit) return out;
    ["beds", "baths", "sleeps"].forEach((k) => { if (edit[k] != null) { out[k] = edit[k]; out.src[k] = "manual"; } });
    Object.entries(edit.flags || {}).forEach(([f, v]) => { if (PROFILE_FLAGS.includes(f) && (v === 0 || v === 1)) { out.flags[f] = v; out.src.flags[f] = "manual"; } });
    return out;
  }

  // ---------------------------------------------------------------------------
  // Matching
  // ---------------------------------------------------------------------------
  const flagOf = (l, f) => ((l.flagSet || new Set(l.flags || [])).has(f) ? 1 : 0);
  const bedOk = (lb, tb, pm1) => tb == null || (pm1 ? Math.abs(lb - tb) <= 1 : lb === tb);
  // A target's setting (kept under the shared "waterfront" key) -> the comps' settings it matches.
  const WATER_LOC = { Downtown: ["Downtown"], City: ["In the city"], Outside: ["Outside the city"] };
  /**
   * Match by location: candidates in the target's zone (here, its area: one of the six Flagstaff clusters) and with its setting (both toggles), bedrooms within +/-1 of
   * the target's, ranked by straight-line distance. Amenities play no part.
   * t: {lat, lng, zone, waterType, beds}; rules: {zone, water, radius}.
   */
  function matchLocation(cands, t, rules) {
    const out = [];
    cands.forEach((l) => {
      if (rules.zone && t.zone && l.zone !== t.zone) return;
      if (rules.water && t.waterType && !(WATER_LOC[t.waterType] || []).includes(l.loc)) return;
      if (!bedOk(l.bedrooms, t.beds, true)) return;
      const d = miles(t.lat, t.lng, l.lat, l.lng);
      if (rules.radius != null && d > rules.radius) return;
      out.push({ l, d });
    });
    return out.sort((a, b) => a.d - b.d || b.l.revenue - a.l.revenue);
  }
  /** How a comp's flags line up with the profile (for chips and the amenity ranking). */
  function amenityInfo(l, prof, prefs) {
    const state = {}, pref = AMENITY_ORDER.filter((f) => (prefs[f] || "prefer") === "prefer");
    PROFILE_FLAGS.forEach((f) => {
      const c = flagOf(l, f), t = prof.flags[f] ? 1 : 0;
      state[f] = c === t ? (c ? "match" : "none") : c ? "extra" : "missing";
    });
    // "Preferred amenities" = the profile's preferred flags that are 1; matched = the comp has it too.
    const has = pref.filter((f) => prof.flags[f]);
    const vec = has.map((f) => (state[f] === "match" ? 1 : 0));
    return { state, vec, prefTotal: has.length, prefMatched: vec.reduce((a, b) => a + b, 0), extra: pref.filter((f) => state[f] === "extra").length };
  }
  /**
   * Match by amenities: the whole market, ranked best to worst. Nothing the profile says is
   * used to exclude a home; the priorities are applied in strict order as sort keys (never one
   * blended score):
   *  1 bedrooms: exact first (or +/-1 counts as a match), then the closer the better;
   *  2 sleeps: within the window counts as a match, then the closer the better;
   *  3 pool: the same as the profile's first;
   *  4 the other flags: "must" (the comp's flag equals the profile's) ranks ahead of "prefer",
   *    which ranks by how many of the profile's preferred amenities the comp has (earlier flags
   *    break ties first); "ignore" plays no part;
   *  then the smaller sleeps difference, then revenue high to low.
   * rules: {bedsExact, sleepsWindow, prefs: {flag: must|prefer|ignore}, pool: null | 0 | 1}
   */
  function matchAmenity(cands, prof, rules) {
    const pool = rules.pool == null ? (prof.flags.pool ? 1 : 0) : rules.pool;
    const tolB = rules.bedsExact ? 0 : 1, win = rules.sleepsWindow == null ? Infinity : rules.sleepsWindow;
    const must = AMENITY_ORDER.filter((f) => rules.prefs[f] === "must");
    const lex = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return b[i] - a[i]; return 0; };
    return cands.map((l) => {
      const bedsDiff = prof.beds == null ? 0 : Math.abs(l.bedrooms - prof.beds);
      const sleepsDiff = prof.sleeps == null ? 0 : Math.abs(l.sleeps - prof.sleeps);
      return { l, info: amenityInfo(l, prof, rules.prefs), bedsDiff, bedsTier: Math.max(0, bedsDiff - tolB), sleepsDiff,
        sleepsTier: win === Infinity ? 0 : Math.max(0, sleepsDiff - win), poolOk: flagOf(l, "pool") === pool,
        mustMiss: must.filter((f) => flagOf(l, f) !== (prof.flags[f] ? 1 : 0)).length };
    }).sort((a, b) => a.bedsTier - b.bedsTier || a.sleepsTier - b.sleepsTier || (a.poolOk ? 0 : 1) - (b.poolOk ? 0 : 1) || a.mustMiss - b.mustMiss ||
      b.info.prefMatched - a.info.prefMatched || lex(a.info.vec, b.info.vec) || a.sleepsDiff - b.sleepsDiff || b.l.revenue - a.l.revenue || b.l.adr - a.l.adr);
  }

  /** Analyst Notes -> as-listed bed / bath, lot, size, "why" bullets, and the target bedrooms after conversion. */
  function parseNotes(text) {
    const t = text || "";
    const grab = (re) => { const m = t.match(re); return m ? m[1].trim() : null; };
    const bb = grab(/Bed\s*\/\s*Bath\s*\(projected\)\s*:\s*([^\n]*)/i), lot = grab(/Lot Size\s*\(sqft\)\s*:\s*([^\n]*)/i), size = grab(/Prop Size\s*\(sqft\)\s*:\s*([^\n]*)/i);
    const out = { bedBathText: bb, lotText: lot, sizeText: size, beds: null, baths: null, lot: null, size: null, targetBeds: null, targetBaths: null, targetFrom: null };
    const m = bb && bb.match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*(.*)$/);
    if (m) { out.beds = +m[1]; out.baths = +m[2]; out.bedBathComment = m[3].trim() || null; }
    // "(I want 5)", "(5 BR with garage to bunk conversion)", "(4 BR ...)": the converted count is the target.
    const cm = out.bedBathComment || "";
    const w = cm.match(/\bwant\s+(\d+)/i) || cm.match(/(\d+)\s*(?:BR|bed(?:room)?s?)\b/i);
    out.targetBeds = w ? +w[1] : out.beds;
    out.targetFrom = w ? "notes: " + cm.replace(/^\(|\)$/g, "") : out.beds != null ? "as listed" : null;
    out.targetBaths = out.baths;
    [["lot", lot], ["size", size]].forEach(([k, s]) => {
      const n = (s || "").match(/^([\d,]+(?:\.\d+)?)\s*(.*)$/);
      if (!n) return;
      out[k] = +n[1].replace(/,/g, ""); out[k + "Comment"] = n[2].replace(/^[\s,]+|[\s,]+$/g, "") || null;
      // "0.56 acre", "2 acre lot": the sheet's lot cell says acres, so store square feet (as the build does).
      if (k === "lot" && /^acres?\b/i.test(n[2].trim())) { out[k + "Comment"] = String(out[k]) + " " + out[k + "Comment"]; out[k] = Math.round(out[k] * 43560); }
    });
    const why = t.includes("Why This Property?") ? t.split("Why This Property?")[1] : "";
    out.why = why.split("\n").map((s) => s.trim()).filter((s) => s.startsWith("--")).map((s) => s.slice(2).replace(/^[\s,]+|[\s,]+$/g, "")).filter(Boolean);
    return out;
  }

  // ---------------------------------------------------------------------------
  // Standard setup lines: on every "UW'ing" sheet, in the same rows of the Optimzation List
  // (Furniture in row 5; Misc, CoHost, Design and Install in rows 16-19). Every new sheet made
  // on this page carries all five. The amounts are Galveston file 101's (the user's choice); a
  // line the starting sheet already prices keeps its own amount. "row" is the slot (0 = row 5).
  // ---------------------------------------------------------------------------
  const STANDARD_SETUP = [
    { label: "Furniture / Decor / Essentials", amount: 50000, row: 0 },
    { label: "Misc", amount: 25000, row: 11 },
    { label: "CoHost Essentials", amount: 3500, row: 12 },
    { label: "Design/Project Management", amount: 25000, row: 13 },
    { label: "Install/Staging/Warehousing", amount: 18250, row: 14 },
  ];
  const setupKey = (s) => String(s || "").toLowerCase().replace(/\s*\/\s*/g, "/").replace(/\s+/g, " ").trim();
  /** The setup list with every standard line: a missing one is added (in its usual row, at file 101's amount);
   *  one with no amount anywhere gets file 101's; a priced one keeps its own amount. */
  function withStandardSetup(setup) {
    const out = (setup || []).map((x) => Object.assign({}, x));
    STANDARD_SETUP.forEach((s) => {
      const same = out.filter((x) => setupKey(x.label) === setupKey(s.label));
      if (!same.length) out.push(Object.assign({}, s));
      else if (same.every((x) => x.amount == null)) same[0].amount = s.amount;
    });
    return out;
  }

  // Standard OPEX lines (monthly), rows 5-19 of the sheet's OPEX block. Every new sheet made on
  // this page carries all fifteen with a value, never empty: Galveston file 101's amounts, rounded,
  // $0 where 101 left a line blank, property taxes $400 (the user, 2026-12-17: "300 or 400 and not
  // 900") and cleaning at 101's $275 x 6 turns. The size-driven lines take the "Not set" rows of the
  // sheet's OPEX Defaults tab once setOpexTables has run. A line the starting sheet already prices keeps its own amount. "std" marks a default
  // the page filled in, so a $0 is written as the sheet's "$ -" rather than a blank cell.
  const STANDARD_OPEX = [
    { label: "Internet", amount: 100 }, { label: "Utilities", amount: 500 }, { label: "Pest Control", amount: 50 },
    { label: "Pool/Hot Tub Maintenance", amount: 200 }, { label: "Outdoor/Landscaping", amount: 100 },
    { label: "Software", amount: 0, note: "Keep at zero" }, { label: "Household Supplies", amount: 250 },
    { label: "Cleaning", amount: null, cleaning: true }, { label: "Other", amount: 0 },
    { label: "Property Taxes (Monthly)", amount: 400 }, { label: "Insurance HOI", amount: 600 }, { label: "CapEx Reserve", amount: 500 },
    { label: "MISC", amount: 0 }, { label: "HOA fees", amount: 0 }, { label: "PMI", amount: 0 },
  ];
  const STANDARD_CLEANING = { cost: 275, turns: 6 };
  /** Inputs with every standard OPEX line priced (missing or blank lines get the defaults) and a cleaning cost and turns. */
  function withStandardOpex(inputs) {
    const out = Object.assign({}, inputs, { opex: (inputs.opex || []).map((o) => Object.assign({}, o)) });
    STANDARD_OPEX.forEach((s) => {
      const same = out.opex.filter((o) => setupKey(o.label) === setupKey(s.label));
      if (!same.length) out.opex.push(Object.assign({ std: 1 }, s));
      else if (!s.cleaning && same.every((o) => o.amount == null)) Object.assign(same[0], { amount: s.amount, std: 1 });
    });
    if (out.cleaningCost == null) out.cleaningCost = STANDARD_CLEANING.cost;
    if (out.cleaningTurns == null) out.cleaningTurns = STANDARD_CLEANING.turns;
    return out;
  }

  // ---------------------------------------------------------------------------
  // My comps: comps the user ticked and confirmed, kept as a table shaped like the UW sheet's comp
  // columns. An entry is {id, tier: low|mid|high|null, edits}; edits hold only what the user changed
  // (url, revenue, bedrooms, sleeps, adr, occupancy as a fraction, notes, flags {name: 0|1}).
  // The row is the listing's own comp row with those edits on top. The tier is a colour mark only:
  // it is never written into the notes or the revenue cases.
  // ---------------------------------------------------------------------------
  const MY_TIERS = ["low", "mid", "high"];
  function myCompRow(l, entry, note) {
    const row = rowFromListing(l, note), e = (entry && entry.edits) || {};
    if (typeof e.url === "string" && e.url.trim()) row.url = e.url.trim();
    ["revenue", "bedrooms", "sleeps", "adr", "occupancy"].forEach((k) => { if (typeof e[k] === "number" && isFinite(e[k])) row[k] = e[k]; });
    if (typeof e.notes === "string") row.notes = e.notes;
    row.flags = Object.assign({}, row.flags, e.flags || {});
    row.tier = entry && MY_TIERS.includes(entry.tier) ? entry.tier : null;
    return row;
  }

  // ---------------------------------------------------------------------------
  // Defaults by size: the market's tables from its Google Sheet's "OPEX Defaults" tab (Boise: Knoxville, TN;
  // Teton Valley: Shenandoah Valley, VA; Flagstaff: Asheville, NC; supplied 2026-12-17; taxes $300 up to
  // 3 BR, $400 from 4). scripts/sync_gsheet.py downloads the tab, the build puts it in
  // data/underwritten.json (opexTables) and the page passes it to setOpexTables. The sheet's Template
  // prices the same lines with formulas over the same tab, from its Bedrooms (K12) and Sq Ft (L12) cells:
  //  - by bedrooms: cleaning cost per turn, turns a year, CapEx reserve, insurance (HOI), household
  //    supplies, software, property taxes. 1-7: a studio counts as 1 and 8+ as 7;
  //  - by sqft: internet, pest control, utilities. The smallest row that covers the home (1,800 sqft ->
  //    the 2,000 row); anything over the last row uses the last row;
  //  - a blank size uses the tab's "Not set" row.
  // A line follows the size while it holds the default for the current size; once typed over it stays.
  // ---------------------------------------------------------------------------
  const BED_LINES = { capex: "CapEx Reserve", insurance: "Insurance HOI", supplies: "Household Supplies", software: "Software", taxes: "Property Taxes (Monthly)" };
  const SQFT_LINES = { internet: "Internet", pest: "Pest Control", utilities: "Utilities" };
  let OPEX_TABLES = null;
  function setOpexTables(t) {
    OPEX_TABLES = t && t.beds && t.sqft ? t : null;
    if (!OPEX_TABLES) return;
    const nb = OPEX_TABLES.bedsNotSet, ns = OPEX_TABLES.sqftNotSet;
    const std = (label, v) => { const s = STANDARD_OPEX.find((x) => setupKey(x.label) === setupKey(label)); if (s && v != null) s.amount = v; };
    if (nb) { Object.keys(BED_LINES).forEach((k) => std(BED_LINES[k], nb[k])); STANDARD_CLEANING.cost = nb.cleaning; STANDARD_CLEANING.turns = nb.turns; }
    if (ns) Object.keys(SQFT_LINES).forEach((k) => std(SQFT_LINES[k], ns[k]));
  }
  const getOpexTables = () => OPEX_TABLES;
  const sizeNum = (x) => (x == null || x === "" || isNaN(Number(x)) ? null : Number(x));
  const bedRow = (beds) => (sizeNum(beds) == null ? null : Math.min(7, Math.max(1, Math.round(Number(beds)))));
  const bedTier = (beds) => (OPEX_TABLES && bedRow(beds) != null ? OPEX_TABLES.beds[String(bedRow(beds))] || null : null);
  const sqftTier = (sqft) => {
    const n = sizeNum(sqft);
    if (!OPEX_TABLES || n == null || n <= 0) return null;
    const rows = OPEX_TABLES.sqft;
    return rows.find((t) => n <= t.sqft) || rows[rows.length - 1];
  };
  /** What the sheet's formulas give for a size: {lines: {label: amount}, cleaningCost, cleaningTurns}; null without tables. */
  function sizeDefaults(size) {
    if (!OPEX_TABLES) return null;
    const b = bedTier(size && size.beds) || OPEX_TABLES.bedsNotSet, q = sqftTier(size && size.sqft) || OPEX_TABLES.sqftNotSet;
    const lines = {};
    Object.keys(BED_LINES).forEach((k) => { lines[BED_LINES[k]] = b[k]; });
    Object.keys(SQFT_LINES).forEach((k) => { lines[SQFT_LINES[k]] = q[k]; });
    return { lines, cleaningCost: b.cleaning, cleaningTurns: b.turns };
  }
  const sizeOf = (inputs) => ({ beds: sizeNum(inputs && inputs.opexBeds), sqft: sizeNum(inputs && inputs.opexSqft) });
  const lineDefault = (d, label) => { const k = Object.keys(d.lines).find((l) => setupKey(l) === setupKey(label)); return k == null ? undefined : d.lines[k]; };
  /**
   * Inputs for a new blank-template listing with the size defaults on top of the standard ones, and the size kept
   * (opexBeds / opexSqft) so the Sheet tab and the Google tab show it. A missing size uses the "Not set" rows.
   * Returns {inputs, used: {beds, sqft}} (used = the table rows applied, for the message shown).
   */
  function withSizeDefaults(inputs, size) {
    const out = withStandardOpex(inputs), d = sizeDefaults(size);
    out.opexBeds = sizeNum(size && size.beds);
    out.opexSqft = sizeNum(size && size.sqft);
    if (d) {
      out.opex.forEach((o) => { const v = lineDefault(d, o.label); if (v !== undefined && !o.cleaning) Object.assign(o, { amount: v, std: 1 }); });
      out.cleaningCost = d.cleaningCost; out.cleaningTurns = d.cleaningTurns;
    }
    const bt = bedTier(size && size.beds), st = sqftTier(size && size.sqft);
    return { inputs: out, used: { beds: bt ? bedRow(size.beds) : null, sqft: st ? st.sqft : null } };
  }
  /**
   * New Bedrooms / Sq Ft for inputs: every size-driven line (and the cleaning cost and turns) that still holds the
   * default for the old size moves to the default for the new one; a line typed over keeps its amount, as on the sheet.
   */
  function applySize(inputs, size) {
    const out = Object.assign({}, inputs, { opex: (inputs.opex || []).map((o) => Object.assign({}, o)) });
    const before = sizeDefaults(sizeOf(inputs));
    const next = { beds: size.beds !== undefined ? sizeNum(size.beds) : sizeNum(inputs.opexBeds), sqft: size.sqft !== undefined ? sizeNum(size.sqft) : sizeNum(inputs.opexSqft) };
    out.opexBeds = next.beds; out.opexSqft = next.sqft;
    const after = sizeDefaults(next);
    if (!before || !after) return out;
    const same = (a, b) => a != null && b != null && Math.abs(Number(a) - Number(b)) < 1e-9;
    out.opex.forEach((o) => {
      const was = lineDefault(before, o.label);
      if (was === undefined || o.cleaning) return;
      if (same(o.amount, was)) o.amount = lineDefault(after, o.label);
    });
    if (same(out.cleaningCost, before.cleaningCost)) out.cleaningCost = after.cleaningCost;
    if (same(out.cleaningTurns, before.cleaningTurns)) out.cleaningTurns = after.cleaningTurns;
    return out;
  }
  /** Whether a size-driven value equals what the sheet's formula gives for these inputs' size (key: an OPEX label, "cleaningCost" or "cleaningTurns"). */
  function followsSize(inputs, key, value) {
    const d = sizeDefaults(sizeOf(inputs));
    if (!d) return false;
    const want = key === "cleaningCost" || key === "cleaningTurns" ? d[key] : lineDefault(d, key);
    return want !== undefined && value != null && Math.abs(Number(value) - Number(want)) < 1e-9;
  }
  const isSizeLine = (label) => [...Object.values(BED_LINES), ...Object.values(SQFT_LINES)].some((l) => setupKey(l) === setupKey(label));

  return { MY_TIERS, myCompRow, setOpexTables, getOpexTables, sizeDefaults, applySize, followsSize, isSizeLine, bedTier, sqftTier, withSizeDefaults, STANDARD_OPEX, STANDARD_CLEANING, withStandardOpex, STANDARD_SETUP, withStandardSetup, setupKey, SHEET_FLAGS, FLAG_LABEL, CLASSES, TAG, roomId, isZillow, valueChanges, classify, canPick, miles, autoNote, retag, rowFromListing, addToSet, appendDistance, parseNotes,
    PROFILE_FLAGS, AMENITY_ORDER, MATCH_ONLY, PROFILE_LABEL, profilePrefill, profileWith, amenityInfo, matchLocation, matchAmenity, flagOf, WATER_LOC };
});
