// Tests for the Flagstaff, AZ underwriting page (no sheets yet: the blank template). Run: node tests/test_underwritten.mjs
// (scripts/build_underwritten.py runs it automatically.)
//  1. Formula check: every underwritten sheet recomputed from its own inputs vs its own outputs.
//  2. CSV export: each sheet exported with its own inputs keeps every non-comp row byte for
//     byte (comp rows come back in revenue order, in US number format); an edited export keeps
//     the amortization block byte for byte, writes inputs where the sheet expects them, and puts
//     each amenity flag under the sheet's own header (110-112 use Firepit / Outdoor Dining / Pack and Play).
//  3. Location rules in the browser (uw-geo.js) match the Python build on every point of
//     tests/fixtures/place_check.json (area, zone, setting, distances to downtown and Snowbowl,
//     inside the city limits), and every listing's own area and setting.
//  4. Comp classes, the picker (Cleaned_Data entire homes only) and copy rows.
//  5. The two matching modes: location keeps to the target's area (one of the six
//     clusters) and its setting, bedrooms +/-1, nearest first; amenities rank the whole market (nothing excluded); comp-set tags, no
//     duplicates, the cap of 15.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const M = require(join(ROOT, "js/underwritten/uw-math.js"));
const C = require(join(ROOT, "js/underwritten/uw-csv.js"));
const G = require(join(ROOT, "js/underwritten/uw-geo.js"));
const R = require(join(ROOT, "js/underwritten/uw-rules.js"));
const Z = require(join(ROOT, "js/underwritten/uw-zillow.js"));
const UW = JSON.parse(readFileSync(join(ROOT, "data/underwritten.json"), "utf8"));
R.setOpexTables(UW.opexTables);  // as the page does on load (the Google Sheet's OPEX Defaults tab)
const COMPS = JSON.parse(readFileSync(join(ROOT, "data/comps.json"), "utf8"));
const GEO = JSON.parse(readFileSync(join(ROOT, "data/geo.json"), "utf8"));
const FIX = JSON.parse(readFileSync(join(ROOT, "tests/fixtures/place_check.json"), "utf8"));
const src = (f) => readFileSync(join(ROOT, "underwriting/source_csv", f), "utf8");
const tpl = (f) => readFileSync(join(ROOT, "underwriting/template", f), "utf8");

let failures = 0, checks = 0;
const fail = (msg) => { failures++; console.log("  FAIL " + msg); };
const ok = (cond, msg) => { checks++; if (!cond) fail(msg); return cond; };

// ---------------------------------------------------------------------------
console.log("1. FORMULA CHECK: sheets recomputed from their own inputs\n");
const versions = UW.properties.flatMap((p) => p.versions.map((v) => ({ name: "file " + v.label + " (" + p.street + ")", v, p })));
for (const { name, v } of versions) {
  const res = M.verify(v);
  const a = v.sheet.amort, excess = (a.paidLast || 0) - a.loan;
  // The amortization block's Total Paydown column runs a few dollars ahead from its month-2 row;
  // the sheet's Principal Pay Down reads it. Reported on the page, not a formula failure.
  const bad = res.rows.filter((r) => r.result === "FAIL" &&
    !(r.key === "principal" && Math.abs(v.sheet.cases.mid.principal - a.paid12) <= 1 && Math.abs(r.diff) <= Math.abs(excess) + 1.5));
  bad.forEach((r) => fail(`${name} ${r.group} ${r.label}: sheet ${r.sheet} vs recomputed ${r.calc}`));
  checks++;
  const quirk = res.rows.filter((r) => r.result === "FAIL").length - bad.length;
  console.log(`  ${bad.length ? "FAIL" : "ok  "} ${name}: ${res.rows.length} outputs, ${res.rows.filter((r) => r.result === "exact").length} exact, ` +
    `${res.rows.filter((r) => r.result === "rounding").length} within display rounding` + (quirk ? `, ${quirk} Principal Pay Down cells reading the Total Paydown column (reported)` : ""));
}

// ---------------------------------------------------------------------------
console.log("\n2. CSV EXPORT\n");
const listings = COMPS.listings;
for (const { v } of versions) {
  const TEXT = src(v.file), S = C.parse(TEXT), L = C.locate(S.rows);
  const compRow = (i) => i >= L.comps.first && i <= L.comps.last;
  const same = C.exportSheet(TEXT, Object.assign({ notes: v.notes, url: v.url }, v.inputs, { comps: v.comps }));
  const O = C.parse(same);
  const other = S.spans.filter((x, i) => !compRow(i) && x !== O.spans[i]).length;
  ok(other === 0, `${v.file}: ${other} non-comp rows changed in an unchanged export`);
  ok(L.comps.flags.join() === v.sheetFlags.join(), `${v.file}: the browser and the build read different amenity columns`);
  // Comp rows: same values (US format), revenue high to low.
  const back = [];
  for (let i = L.comps.first; i <= L.comps.last; i++) if (O.rows[i][L.comps.col]) back.push(O.rows[i].slice(L.comps.col, L.comps.col + 15));
  ok(back.length === v.comps.length, `${v.file}: ${back.length} comp rows written back, ${v.comps.length} in the sheet`);
  ok(back.every((r, i) => !i || +r[1].replace(/[$,]/g, "") <= +back[i - 1][1].replace(/[$,]/g, "")), `${v.file}: comp rows not revenue high to low`);
  const byUrl = new Map(v.comps.map((c) => [c.url, c]));
  ok(back.every((r) => { const c = byUrl.get(r[0]); return c && Math.abs(+r[1].replace(/[$,]/g, "") - c.revenue) < 0.01 && Math.abs(parseFloat(r[5]) / 100 - c.occupancy) < 1e-6 &&
    L.comps.flags.every((f, k) => +r[6 + k] === (c.flags[f] ? 1 : 0)); }), `${v.file}: a comp value or flag changed on export`);
  // Edited: new price, revenue, and four listings as comps.
  const m = Object.assign({ notes: v.notes, url: v.url }, JSON.parse(JSON.stringify(v.inputs)), { price: 512345, revenue: { low: 101000, mid: 121000, high: 141000 },
    comps: [listings[5], listings[0], listings[12], listings[40]].map((l) => R.rowFromListing(l, "note\twith tab")) });
  const out = C.exportSheet(TEXT, m), E = C.parse(out);
  ok(C.amortBlock(out) === C.amortBlock(TEXT), `${v.file}: amortization block differs after an edit`);
  ok(E.rows[L.price[0]][L.price[1]] === " $ 512,345 " && E.rows[L.revenue[1][0]][L.revenue[1][1]] === " $ 121,000 ", `${v.file}: price / revenue not written where the sheet expects`);
  const l0 = listings[5], r0 = E.rows.slice(L.comps.first, L.comps.last + 1).find((r) => r[L.comps.col] === l0.url);
  ok(r0 && L.comps.flags.every((f, k) => +r0[L.comps.col + 6 + k] === (l0.flags.includes(f) ? 1 : 0)), `${v.file}: a listing's flags not under the sheet's own amenity columns`);
  console.log(`  ok   ${v.file}: non-comp rows unchanged; comps back in revenue order; amortization rows ${L.amort.first + 1}-${L.amort.last + 1} identical after an edit; columns ${v.compHeader.slice(6, 14).join(", ")}`);
}

// The blank template a new listing starts from (until this market has its own sheets).
for (const T of UW.templates || []) {
  const TEXT = tpl(T.file), S = C.parse(TEXT), L = C.locate(S.rows);
  const same = C.exportSheet(TEXT, Object.assign({ notes: S.rows[L.notes[0]][L.notes[1]], url: S.rows[L.url[0]][L.url[1]] }, T.sheetInputs));
  ok(same === TEXT, `template ${T.file}: exported with its own inputs is not byte-identical`);
  const I = T.inputs;
  ok(I.price == null && I.setup.length === 5 && I.setup.every((x) => R.STANDARD_SETUP.some((s) => s.label === x.label && s.amount === x.amount)) && I.opex.every((o) => o.cleaning || o.amount != null) && I.cleaningCost === 275 && ["low", "mid", "high"].every((c) => I.revenue[c] == null),
    "template: revenue not blank, an OPEX line unpriced, or setup isn't exactly the five standard lines");
  ok(Object.keys(T.kept).every((k) => I[k] === T.kept[k] && T.kept[k] === T.sheetInputs[k]), "template: financing / tax assumptions differ from the sheet's");
  const m = Object.assign(JSON.parse(JSON.stringify(I)), { notes: "Property Details:\n-- Bed / Bath (projected): 3 / 2", url: "https://www.zillow.com/homedetails/1-Test-Rd-Santa-Rosa-Beach-FL-32459/1_zpid/", price: 650000,
    comps: [listings[5], listings[0], listings[12]].map((l) => R.rowFromListing(l, "n")) });
  const out = C.exportSheet(TEXT, m), O = C.parse(out);
  ok(C.amortBlock(out) === C.amortBlock(TEXT), "template: amortization block differs after a new-listing export");
  let left = 0;
  for (let i = L.setup.first; i <= L.setup.last; i++) if ((O.rows[i][L.setup.col] || O.rows[i][L.setup.col + 1]) && !R.STANDARD_SETUP.some((s) => R.setupKey(s.label) === R.setupKey(O.rows[i][L.setup.col]))) left++;
  for (let i = L.opex.first; i <= L.opex.last; i++) if (O.rows[i][L.opex.col].trim() && !O.rows[i][L.opex.col + 1].trim()) left++;
  ok(left === 0 && O.rows[L.cleaningCost[0]][L.cleaningCost[1]] === " $ 275 ", `template: ${left} other-market setup lines left in or OPEX lines left empty`);
  ok(L.comps.flags.join() === UW.sheetFlags.join(), "template: copy rows and the template's comp columns differ");
  console.log(`  ok   template ${T.file}: byte-identical with its own inputs; new listing keeps the amortization block, standard setup and OPEX, cleaning; columns ${L.comps.header.slice(6, 14).join(", ")}`);
}

// ---------------------------------------------------------------------------
console.log("\n3. LOCATION RULES: browser vs build\n");
G.init(GEO, listings);
{
  let bad = 0;
  for (const p of FIX.points) {
    const c = G.classify(p.lat, p.lng);
    if (c.loc !== p.loc || c.zone !== p.zone || c.town !== p.town || c.area !== p.area || c.inCity !== p.inCity || Math.abs(c.beachKm - p.beachKm) > 0.0015 || Math.abs(c.snowKm - p.snowKm) > 0.011) {
      bad++;
      if (bad <= 5) fail(`point ${p.lat},${p.lng}: browser ${c.loc}/${c.zone}/${c.area}/${c.beachKm} vs build ${p.loc}/${p.zone}/${p.area}/${p.beachKm}`);
    }
  }
  checks++;
  if (bad) fail(`${bad} of ${FIX.points.length} points disagree`);
  const counts = {};
  FIX.points.forEach((p) => (counts[p.loc] = (counts[p.loc] || 0) + 1));
  console.log(`  ${bad ? "FAIL" : "ok  "} ${FIX.points.length} points agree on setting, city limits, zone, area and distances to downtown and Snowbowl (${Object.entries(counts).map(([k, v]) => k + " " + v).join(", ")})`);
  let own = 0;
  listings.forEach((l) => { const c = G.classify(l.lat, l.lng); if (c.town === l.town && c.zone === l.zone && c.area === l.area && c.loc === l.loc && c.inCity === l.inCity && Math.abs(c.beachKm - l.beachKm) < 0.0015 && Math.abs(c.snowKm - l.snowKm) < 0.011) own++; });
  ok(own === listings.length, `listings: ${own} of ${listings.length} get their own area, setting and distances`);
  console.log(`  ok   every listing's own point gives its area (cluster), zone, setting and distances (${own} of ${listings.length})`);
  // A setting chosen on the card wins over the pin.
  const far = listings.find((l) => l.loc === "Outside the city");
  ok(G.classify(far.lat, far.lng, "", "City").loc === "In the city" && G.classify(far.lat, far.lng).loc === "Outside the city" && G.classify(far.lat, far.lng).waterfrontDefault === "Outside", "a setting chosen on the card does not win");
  ok(G.classify(GEO.downtown.lat, GEO.downtown.lng).loc === "Downtown" && G.inCity(GEO.downtown.lat, GEO.downtown.lng), "Heritage Square is not downtown / in the city");
  const a = G.zillowAddress("https://www.zillow.com/homedetails/1234-N-Fort-Valley-Rd-Flagstaff-AZ-86001/232874173_zpid/");
  ok(a && a.street === "1234 N Fort Valley Rd" && a.city === "Flagstaff" && a.state === "AZ" && a.zip === "86001" && a.zpid === "232874173", "Zillow slug not read: " + JSON.stringify(a));
  const k = G.zillowAddress("https://www.zillow.com/homedetails/1-Toho-Trl-Kachina-Village-AZ-86001/1_zpid/");
  ok(k && k.city === "Kachina Village" && k.street === "1 Toho Trl", "two-word city not read: " + JSON.stringify(k));
  const rb = G.zillowAddress("https://www.zillow.com/homes/2733-Arido-Ovi,-Flagstaff,-AZ-86005_rb/");
  ok(rb && rb.street === "2733 Arido Ovi" && rb.city === "Flagstaff" && rb.zip === "86005" && rb.zpid === null, "Zillow address-search link not read: " + JSON.stringify(rb));
  const pl = UW.properties.map((p) => [p, G.classify(p.geo.lat, p.geo.lng)]);
  ok(pl.every(([p, c]) => c.area === p.place.area), "a target's area differs between the browser and the build");
}

// ---------------------------------------------------------------------------
console.log("\n4. COMP CLASSES, PICKER, COPY ROWS\n");
const byId = new Map(listings.map((l) => { l.flagSet = new Set(l.flags); return [l.id, l]; }));
const ctx = { byId, index: UW.audit.index || {}, badUrls: UW.audit.badUrls || {} };
{
  const l = listings[0];
  ok(R.classify({ url: "https://www.zillow.com/homedetails/1-Main-St-Flagstaff-AZ-86001/1_zpid/" }, ctx).cls === "zillow", "a Zillow URL is not an error");
  ok(R.classify({ url: "Mountain cabin - Houses for Rent in Flagstaff" }, ctx).cls === "badurl", "a title is not flagged as a bad URL");
  ok(["usable", "possibly"].includes(R.classify(R.rowFromListing(l, ""), ctx).cls), "a listing's own row is not usable");
  ok(R.classify(R.rowFromListing(l, ""), ctx).changes.length === 0, "a listing's own row shows value changes");
  ok(COMPS.otherRooms.length === 31 && listings.every((x) => R.canPick(x.id, byId)) && COMPS.otherRooms.every((id) => !R.canPick(id, byId)), "every entire home must be pickable and the 31 private / hotel rooms not");
  const tsv = C.compsTSV([R.rowFromListing(listings[3], "a"), R.rowFromListing(listings[0], "b")]).split("\n");
  ok(tsv.length === 2 && tsv.every((r) => r.split("\t").length === 15) && +tsv[0].split("\t")[1] >= +tsv[1].split("\t")[1], "copied rows are not 15 columns in revenue order");
  ok(COMPS.n === 856 && listings.length === 856, "comps.json is not the 856 entire homes");
  ok(COMPS.areas.map((a) => a.name).join() === "Downtown & NAU,East Flagstaff,Southwest Flagstaff,Fort Valley,Doney Park & Timberline,Kachina Village & Mountainaire", "the areas are not the six clusters");
  ok(listings.filter((l) => l.flags.includes("mountain_view")).length > 200 && COMPS.minRevDefault === null, "mountain view flag missing or a default revenue floor set");
  console.log("  ok   Zillow URL / title / workbook row classes; 856 entire homes pickable, 31 rooms not; six areas; copy rows 15 columns, revenue high to low");
}

// ---------------------------------------------------------------------------
console.log("\n5. MATCHING\n");
{
  const prof = (beds, flags) => ({ beds, baths: 1, sleeps: beds * 2 + 2, flags: Object.fromEntries(R.PROFILE_FLAGS.map((f) => [f, (flags || []).includes(f) ? 1 : 0])) });
  // A target in Downtown & NAU and one in Kachina Village & Mountainaire, at the listings' own area centres.
  const at = (id) => { const ls = listings.filter((l) => l.area === id); const lat = ls.reduce((x, l) => x + l.lat, 0) / ls.length, lng = ls.reduce((x, l) => x + l.lng, 0) / ls.length; return Object.assign({ lat, lng }, G.classify(lat, lng)); };
  const vt = at("central"), ct = at("kachina");
  ok(vt.zone === "central" && ct.zone === "kachina", "test targets are not in the expected areas: " + vt.zone + ", " + ct.zone);
  const above = listings;
  const vm = R.matchLocation(above, { lat: vt.lat, lng: vt.lng, zone: vt.zone, beds: 3 }, { zone: true });
  const cm = R.matchLocation(above, { lat: ct.lat, lng: ct.lng, zone: ct.zone, beds: 3 }, { zone: true });
  ok(vm.length > 0 && vm.every((x) => x.l.zone === "central" && Math.abs(x.l.bedrooms - 3) <= 1), "Downtown & NAU target: a match from another area or beyond bedrooms +/-1");
  ok(cm.length > 0 && cm.every((x) => x.l.zone === "kachina" && Math.abs(x.l.bedrooms - 3) <= 1), "Kachina Village target: a match from another area or beyond bedrooms +/-1");
  ok([vm, cm].every((m) => m.every((x, i) => !i || x.d >= m[i - 1].d)), "location matches are not nearest first");
  const off = R.matchLocation(above, { lat: vt.lat, lng: vt.lng, zone: vt.zone, beds: 3 }, { zone: false });
  ok(off.length > vm.length && off.some((x) => x.l.zone !== "central"), "turning 'same area' off does not widen the match");
  const gm = R.matchLocation(above, { lat: vt.lat, lng: vt.lng, zone: vt.zone, waterType: "Downtown", beds: 2 }, { zone: true, water: true });
  ok(gm.length > 0 && gm.every((x) => x.l.zone === "central" && x.l.loc === "Downtown"), "same setting: a downtown target matched a home outside downtown");
  console.log(`  ok   location: Downtown & NAU 3BR target ${vm.length} matches (all Downtown & NAU), Kachina Village 3BR target ${cm.length} (all Kachina Village & Mountainaire), nearest first; area off widens to ${off.length}; a downtown 2BR gets ${gm.length}, all Downtown`);
  const am = R.matchAmenity(listings, prof(2, ["hot_tub"]), { bedsExact: true, sleepsWindow: 2, pool: null, prefs: Object.fromEntries(R.AMENITY_ORDER.map((f) => [f, "prefer"])) });
  ok(am.length === listings.length, "amenity ranking dropped homes (it must rank the whole market)");
  const firstOff = am.findIndex((x) => x.bedsTier > 0);
  ok(firstOff < 0 || am.slice(firstOff).every((x) => x.bedsTier > 0), "amenity ranking: an off-bedroom home ranks above an exact one");
  ok(am[0].l.bedrooms === 2 && !am[0].l.flagSet.has("pool"), "amenity ranking: the top home is not a 2BR with no pool (the profile has none)");
  // Within the same bedroom, sleeps and pool tier, homes with the preferred hot tub come first.
  const tier = (x) => [x.bedsTier, x.sleepsTier, x.poolOk ? 0 : 1].join();
  ok(am.every((x, i) => !i || tier(x) !== tier(am[i - 1]) || !(x.l.flagSet.has("hot_tub") && !am[i - 1].l.flagSet.has("hot_tub"))), "amenity ranking: a hot-tub home ranks below one without in the same tier");
  ok(am.findIndex((x) => x.l.bedrooms !== 2) === listings.filter((l) => l.bedrooms === 2).length, "amenity ranking: not every 2BR ranks first");
  console.log(`  ok   amenities: all ${am.length} homes ranked, bedrooms, sleeps and pool before the hot tub; top: ${am[0].l.title} (${am[0].l.bedrooms}BR, no pool)`);
  // Comp set: tags, no duplicates, cap of 15.
  const t = { lat: ct.lat, lng: ct.lng, street: "123 Example Rd" };
  const note = (mode) => (l) => R.autoNote(l, "Kachina Village & Mountainaire", t, mode, null);
  let rows = [];
  ({ rows } = R.addToSet(rows, cm[0].l, { byId, mode: "location", note: note("location") }));
  let r2 = R.addToSet(rows, cm[0].l, { byId, mode: "location", note: note("location") });
  ok(r2.result === "duplicate" && r2.rows.length === 1, "adding the same comp twice duplicated it");
  r2 = R.addToSet(rows, cm[0].l, { byId, mode: "amenity", note: note("amenity") });
  ok(r2.result === "both" && /^\[Location \+ Amenity match\] /.test(r2.rows[0].notes), "a comp found by both modes is not retagged");
  ok(/^\[Location match\] \d+\.\d mi from 123 Example Rd · \d+BR\/[\d.]+BA · sleeps \d+/.test(rows[0].notes) && / · (Downtown|In the city|Outside the city) · Kachina Village & Mountainaire$/.test(rows[0].notes),
    "auto note not in the expected form: " + rows[0].notes);
  let full = [];
  listings.slice(0, 20).forEach((l) => { full = R.addToSet(full, l, { byId, mode: "location", note: note("location") }).rows; });
  ok(full.length === 15, "the comp set is not capped at 15");
  console.log("  ok   comp set: no duplicates, retag to [Location + Amenity match], note: " + rows[0].notes);
}

// ---------------------------------------------------------------------------
console.log("\nSTANDARD SETUP LINES: every new sheet carries the five, at Galveston file 101's amounts\n");
{
  const bad = (m) => fail("standard setup: " + m);
  const WANT = [["Furniture / Decor / Essentials", 50000, 5], ["Misc", 25000, 16], ["CoHost Essentials", 3500, 17], ["Design/Project Management", 25000, 18], ["Install/Staging/Warehousing", 18250, 19]];
  const key = (s) => R.setupKey(s);
  const fresh = R.withStandardSetup([]);
  if (!(fresh.length === 5 && WANT.every(([l, a]) => fresh.some((x) => key(x.label) === key(l) && x.amount === a)))) bad("an empty setup doesn't get the five lines at 101's amounts");
  const kept = R.withStandardSetup([{ label: "Furniture / Decor / Essentials", amount: 15000 }, { label: "Hot Tub", amount: 16000 }, { label: "Misc", amount: 50000 }, { label: "Misc", amount: null }]);
  if (!(kept.find((x) => key(x.label) === key("Furniture / Decor / Essentials")).amount === 15000 && kept.filter((x) => key(x.label) === "misc").map((x) => x.amount).join() === "50000," && kept.length === 7))
    bad("a priced line was changed, or a second Misc was filled");
  const filled = R.withStandardSetup([{ label: "Misc", amount: null }]);
  if (filled.find((x) => key(x.label) === "misc").amount !== 25000) bad("a blank Misc line wasn't given 101's amount");
  // Exported from this site's new-listing template, the five land in rows 5 and 16-19 with their amounts.
  const tdir = (UW.templates || []).some((t) => t.file === UW.templateFile) ? "underwriting/template" : "underwriting/source_csv";
  const TT = readFileSync(join(ROOT, tdir, UW.templateFile), "utf8"), P0 = C.parse(TT), L0 = C.locate(P0.rows);
  const base = (UW.templates || []).find((t) => t.file === UW.templateFile);
  const inputs = base ? JSON.parse(JSON.stringify(base.inputs)) : JSON.parse(JSON.stringify(UW.properties.flatMap((p) => p.versions).find((v) => v.file === UW.templateFile).inputs));
  inputs.setup = R.withStandardSetup(inputs.setup);
  const out = C.parse(C.exportSheet(TT, Object.assign(inputs, { notes: "n", url: "https://www.zillow.com/homedetails/1-Test-Rd/1_zpid/", price: 400000, comps: [] })));
  const cell = (r) => [out.rows[r - 1][L0.setup.col].trim(), out.rows[r - 1][L0.setup.col + 1].trim()];
  const placed = WANT.every(([l, a, r]) => key(cell(r)[0]) === key(l) && (base ? cell(r)[1].replace(/[$\s,]/g, "") === String(a) : cell(r)[1] !== ""));
  if (!placed) bad("exported template rows 5/16-19: " + WANT.map(([, , r]) => cell(r).join(" ")).join(" | "));
  console.log("  " + (placed ? "ok  " : "FAIL") + " " + UW.templateFile + ": rows 5, 16, 17, 18, 19 hold " + WANT.map(([, , r]) => cell(r).join(" ")).join(" · "));
}

// ---------------------------------------------------------------------------
console.log("\nZILLOW SEARCH LINKS: the frame, the filters, the URL\n");
{
  const bad = (m) => fail("zillow: " + m);
  const parse = (u) => JSON.parse(decodeURIComponent(u.split("searchQueryState=")[1]));
  const frames = [["whole market", COMPS.marketBbox, listings]].concat(COMPS.areas.map((a) => [a.name, a.bbox, listings.filter((l) => l.area === a.id)]));
  frames.forEach(([name, b, ls]) => {
    const q = parse(Z.url(b, { beds: 3, baths: 2 })), m = q.mapBounds;
    if (!(b[0] < b[2] && b[1] < b[3] && m.south === b[0] && m.north === b[2] && m.west === b[1] && m.east === b[3])) bad(name + ": the frame is not south < north, west < east, or was changed");
    const inside = ls.filter((l) => l.lat >= b[0] && l.lat <= b[2] && l.lng >= b[1] && l.lng <= b[3]).length;
    if (inside < ls.length * 0.95) bad(name + ": the frame holds only " + inside + " of its " + ls.length + " comps");
    if (!(m.south > 34.9 && m.north < 35.5 && m.west > -112 && m.east < -111.3)) bad(name + ": the frame is not round Flagstaff");
  });
  const q = parse(Z.url(COMPS.marketBbox, { beds: 3, baths: 2.5 }));
  if (!(Z.url(COMPS.marketBbox).startsWith("https://www.zillow.com/flagstaff-az/?searchQueryState=") && q.filterState.beds.min === 3 && q.filterState.baths.min === 2.5 && q.isMapVisible && q.usersSearchTerm === "Flagstaff, AZ")) bad("the URL or its filters are not as expected");
  const any = parse(Z.url(COMPS.marketBbox, { beds: 0, baths: 0 }));
  if (any.filterState.beds || any.filterState.baths) bad("'Any' beds / baths still sends a minimum");
  console.log("  " + (failures ? "FAIL" : "ok  ") + " frames for the whole market and the six areas hold their comps (" + frames.map(([n, , ls]) => ls.length).join(", ") + "); URL = zillow.com/flagstaff-az/ + searchQueryState with mapBounds, beds / baths minimums only when set");
}

// ---------------------------------------------------------------------------
console.log("\nMY COMPS: a comp's sheet row with the user's edits on top; the Low / Mid / High mark is a colour only\n");
{
  const bad = (m) => fail("my comps: " + m);
  const l = listings[3];
  const own = R.rowFromListing(l, "n");
  const plain = R.myCompRow(l, { id: l.id, tier: null, edits: {} }, "n");
  if (JSON.stringify(Object.assign({}, plain, { tier: undefined })) !== JSON.stringify(Object.assign({}, own, { tier: undefined })) || plain.tier !== null) bad("an unedited entry is not the listing's own row");
  const e = { id: l.id, tier: "high", edits: { revenue: 99999, bedrooms: 4, sleeps: 9, adr: 301.5, occupancy: 0.5, url: " https://www.airbnb.com/rooms/1 ", notes: "my note", flags: { hot_tub: 0, sauna: 1 } } };
  const r = R.myCompRow(l, e, "n");
  if (!(r.revenue === 99999 && r.bedrooms === 4 && r.sleeps === 9 && r.adr === 301.5 && r.occupancy === 0.5 && r.url === "https://www.airbnb.com/rooms/1" && r.notes === "my note" && r.flags.hot_tub === 0 && r.flags.sauna === 1 && r.tier === "high")) bad("edits not applied: " + JSON.stringify(r));
  if (r.flags.game_room !== own.flags.game_room || l.revenue === 99999) bad("an unedited flag changed, or the listing itself was changed");
  if (R.myCompRow(l, { id: l.id, tier: "purple", edits: {} }, "n").tier !== null) bad("an unknown mark is kept");
  if (R.myCompRow(l, { id: l.id, tier: "mid", edits: { notes: "" } }, "n").notes !== "") bad("a notes cell the user emptied comes back");
  if (R.myCompRow(l, { id: l.id, edits: { revenue: "abc", bedrooms: NaN } }, "n").revenue !== own.revenue) bad("a non-number replaced a value");
  const a = R.myCompRow(listings[0], { id: listings[0].id, tier: "low", edits: { revenue: 1000 } }, ""), b = R.myCompRow(listings[1], { id: listings[1].id, tier: null, edits: { revenue: 500000 } }, "");
  const lines = C.compsTSV([a, b]).split("\n");
  if (!(lines.length === 2 && lines.every((x) => x.split("\t").length === 15) && lines[0].split("\t")[1] === "500000" && lines[1].split("\t")[1] === "1000" && !/low|mid|high/i.test(lines.join("")))) bad("sheet rows: not 15 columns, not revenue high to low on the edited values, or the mark leaked into the text");
  console.log("  " + (failures ? "FAIL" : "ok  ") + " edits (revenue, bedrooms, sleeps, ADR, occupancy, URL, notes, amenity flags) sit on top of the listing's own row; marks are colour only; copy rows are 15 columns in edited-revenue order");
}

// ---------------------------------------------------------------------------
console.log("\nSTANDARD OPEX LINES: every new sheet carries all fifteen, priced; size-driven lines from the sheet's OPEX Defaults tab\n");
{
  const bad = (m) => fail("standard OPEX: " + m);
  const T = UW.opexTables;
  if (!(T && T.beds && Object.keys(T.beds).length === 7 && T.bedsNotSet && T.sqft && T.sqft.length && T.sqftNotSet)) bad("data/underwritten.json has no opexTables (run scripts/sync_gsheet.py)");
  const nb = T.bedsNotSet, ns = T.sqftNotSet;
  const fresh = R.withStandardOpex({ opex: [], cleaningCost: null, cleaningTurns: null });
  if (!(fresh.opex.length === 15 && fresh.opex.every((o) => o.cleaning || typeof o.amount === "number") && fresh.cleaningCost === nb.cleaning && fresh.cleaningTurns === nb.turns)) bad("an empty OPEX list isn't filled");
  const wantTotal = 200 + 100 + ns.internet + ns.utilities + ns.pest + nb.software + nb.supplies + nb.taxes + nb.insurance + nb.capex + nb.cleaning * nb.turns;
  if (M.opexMonthly(fresh) !== wantTotal) bad("the defaults total $" + M.opexMonthly(fresh) + " a month, not $" + wantTotal);
  // Property taxes: $300 or $400 a month, never the old $900 (the user, 2026-12-17).
  const taxes = Object.values(T.beds).map((r) => r.taxes).concat([nb.taxes, fresh.opex.find((o) => o.label === "Property Taxes (Monthly)").amount]);
  if (!taxes.every((t) => t === 300 || t === 400)) bad("property taxes not $300 / $400: " + taxes.join(", "));
  const kept = R.withStandardOpex({ opex: [{ label: "Property Taxes (Monthly)", amount: 385 }, { label: "PMI", amount: null }], cleaningCost: 150, cleaningTurns: 8 });
  if (!(kept.opex.find((o) => o.label === "Property Taxes (Monthly)").amount === 385 && kept.opex.find((o) => o.label === "PMI").amount === 0 && kept.cleaningCost === 150 && kept.cleaningTurns === 8))
    bad("a priced line or the cleaning cost changed, or a blank line wasn't filled");
  // Size defaults, as the Template's formulas: bedrooms -> cleaning x turns, CapEx, insurance, supplies, software, taxes; sqft -> internet, pest control, utilities.
  {
    const line = (o, l) => o.opex.find((x) => R.setupKey(x.label) === R.setupKey(l)).amount;
    const blank = { opex: [], cleaningCost: null, cleaningTurns: null };
    const tier = (sq) => T.sqft.find((t) => sq <= t.sqft) || T.sqft[T.sqft.length - 1];
    const bedsLike = (o, r) => o.cleaningCost === r.cleaning && o.cleaningTurns === r.turns && line(o, "CapEx Reserve") === r.capex && line(o, "Insurance HOI") === r.insurance &&
      line(o, "Household Supplies") === r.supplies && line(o, "Software") === r.software && line(o, "Property Taxes (Monthly)") === r.taxes;
    const sqftLike = (o, r) => line(o, "Internet") === r.internet && line(o, "Pest Control") === r.pest && line(o, "Utilities") === r.utilities;
    const a = R.withSizeDefaults(blank, { beds: 4, sqft: 2400 }), o = a.inputs;
    if (!bedsLike(o, T.beds["4"])) bad("4 BR defaults are not the 4 BR row");
    if (!(sqftLike(o, tier(2400)) && a.used.sqft === tier(2400).sqft && a.used.beds === 4 && o.opexBeds === 4 && o.opexSqft === 2400)) bad("2,400 sqft is not the " + tier(2400).sqft + " row, or the size isn't kept");
    const first = T.sqft[0], last = T.sqft[T.sqft.length - 1];
    const sq = T.sqft.flatMap((t, i) => [[t.sqft, t], [t.sqft + 1, T.sqft[i + 1] || last]]).concat([[9000, last], [400, first]]);
    sq.forEach(([n, r]) => { const x = R.withSizeDefaults(blank, { beds: 3, sqft: n }).inputs; if (!sqftLike(x, r)) bad(n + " sqft gives utilities " + line(x, "Utilities") + ", pest " + line(x, "Pest Control")); });
    [[0, 1], [1, 1], [2, 2], [3, 3], [5, 5], [6, 6], [7, 7], [9, 7]].forEach(([b, used]) => { const x = R.withSizeDefaults(blank, { beds: b, sqft: 1000 }); if (x.used.beds !== used || !bedsLike(x.inputs, T.beds[String(used)])) bad(b + " BR gives the " + x.used.beds + " BR row"); });
    const none = R.withSizeDefaults(blank, {});
    if (!(bedsLike(none.inputs, nb) && sqftLike(none.inputs, ns) && none.used.beds === null && none.used.sqft === null && none.inputs.opexBeds === null)) bad("no size should give the Not set rows");
    const half = R.withSizeDefaults(blank, { beds: 2 });
    if (!(bedsLike(half.inputs, T.beds["2"]) && sqftLike(half.inputs, ns))) bad("bedrooms only: sqft lines should be the Not set row");
    // A new size moves the lines still at their default; a line typed over stays (as on the sheet).
    const typed = JSON.parse(JSON.stringify(o));
    typed.opex.find((x) => x.label === "Utilities").amount = 999;
    const moved = R.applySize(typed, { beds: 2, sqft: 1200 });
    if (!(line(moved, "Utilities") === 999 && line(moved, "Internet") === tier(1200).internet && line(moved, "Pest Control") === tier(1200).pest && line(moved, "Insurance HOI") === T.beds["2"].insurance &&
      moved.cleaningCost === T.beds["2"].cleaning && moved.cleaningTurns === T.beds["2"].turns && moved.opexBeds === 2 && moved.opexSqft === 1200)) bad("applySize: defaults didn't follow the size, or a typed-over line moved");
    const onlyBeds = R.applySize(o, { beds: 6 });
    if (!(onlyBeds.opexSqft === 2400 && sqftLike(onlyBeds, tier(2400)) && bedsLike(onlyBeds, T.beds["6"]))) bad("applySize with bedrooms only changed the sqft lines");
    if (!(R.followsSize(o, "Utilities", tier(2400).utilities) && !R.followsSize(typed, "Utilities", 999) && R.followsSize(o, "cleaningTurns", T.beds["4"].turns))) bad("followsSize is wrong");
    console.log("  ok   size defaults from the OPEX Defaults tab: 4 BR / 2,400 sqft -> the 4 BR row (cleaning $" + T.beds["4"].cleaning + " x " + T.beds["4"].turns + ", taxes $" + T.beds["4"].taxes +
      ") and the " + tier(2400).sqft + " sqft row (utilities $" + tier(2400).utilities + "); sqft and bedroom edges; no size = Not set rows; taxes $300 / $400; a new size moves only lines still at their default");
  }
  // Exported from this site's new-listing template (blank lines and all), every OPEX row has a value; zeros show as "$ -".

  const tdir = (UW.templates || []).some((t) => t.file === UW.templateFile) ? "underwriting/template" : "underwriting/source_csv";
  const TT = readFileSync(join(ROOT, tdir, UW.templateFile), "utf8"), L0 = C.locate(C.parse(TT).rows);
  const base = (UW.templates || []).find((t) => t.file === UW.templateFile) || UW.properties.flatMap((p) => p.versions).find((v) => v.file === UW.templateFile);
  const inputs = R.withStandardOpex(Object.assign(JSON.parse(JSON.stringify(base.inputs)), { setup: R.withStandardSetup(base.inputs.setup) }));
  const out = C.parse(C.exportSheet(TT, Object.assign(inputs, { notes: "n", url: "https://www.zillow.com/homedetails/1-Test-Rd/1_zpid/", price: 400000, comps: [] })));
  const empty = [];
  for (let i = L0.opex.first; i <= L0.opex.last; i++) if (out.rows[i][L0.opex.col].trim() && !out.rows[i][L0.opex.col + 1].trim()) empty.push(out.rows[i][L0.opex.col].trim());
  if (empty.length) bad("exported OPEX lines left empty: " + empty.join(", "));
  const shown = [];
  for (let i = L0.opex.first; i <= L0.opex.last; i++) shown.push(out.rows[i][L0.opex.col].trim() + " " + out.rows[i][L0.opex.col + 1].trim());
  console.log("  " + (empty.length ? "FAIL" : "ok  ") + " " + UW.templateFile + ": " + shown.join(" · "));
}

// ---------------------------------------------------------------------------
console.log("\nGOOGLE SHEET: the cells the page writes into a tab made from the Template\n");
{
  const bad = (m) => fail("Google Sheet cells: " + m);
  // The Template tab's formula cells above the amortization block (read from the Google Sheet, 2026-12-17).
  const FORMULAS = new Set(["D10", "D11", "I12", "D14", "D17", "D20", "F20", "I20"]);
  const GS = UW.gsheet;
  ok(GS && GS.id && GS.url && GS.templateGid != null && UW.templateFile === "UW'ing - template (Google Sheet).csv", "the page's template is not the Google Sheet's Template tab");
  const TT = tpl(UW.templateFile), T0 = UW.templates.find((t) => t.file === UW.templateFile);
  const inputs = R.withSizeDefaults(Object.assign(JSON.parse(JSON.stringify(T0.inputs)), { setup: R.withStandardSetup(T0.inputs.setup) }), { beds: 4, sqft: 2400 }).inputs;
  const B4 = UW.opexTables.beds["4"];
  const comps = [{ url: "https://www.airbnb.com/rooms/1", revenue: 81594, bedrooms: 3, sleeps: 8, adr: 403.77, occupancy: 0.7151, flags: { hot_tub: 1, fire_pit: 1 }, notes: "[Location match] 0.6 mi from 1 Test Rd" },
    { url: "https://www.airbnb.com/rooms/2", revenue: 102564, bedrooms: 4, sleeps: 10, adr: 512.5, occupancy: 0.55, flags: {}, notes: "" }];
  const model = Object.assign(inputs, { notes: "Property Details:\n-- Bed / Bath (projected): 4 / 3", url: "https://www.zillow.com/homedetails/1-Test-Rd/1_zpid/", price: 450000,
    revenue: { low: 70000, mid: 85000, high: 100000 }, comps });
  const cells = C.sheetCells(TT, model), at = Object.fromEntries(cells);
  ok(cells.length === new Set(cells.map((c) => c[0])).size, "a cell is written twice");
  const hitF = cells.filter(([a]) => FORMULAS.has(a) || +a.slice(1) >= 27 && a.charCodeAt(0) < 72);
  ok(!hitF.length, "writes formula cells: " + hitF.map((c) => c[0]).join(", "));
  const want = { F3: model.url, K2: model.notes, D9: 450000, C10: 0.1, D12: 0.0725, C14: 0.03, D26: 70000, E26: 85000, F26: 100000, E5: "Furniture / Decor / Essentials", F5: 50000,
    E16: "Misc", F16: 25000, K12: 4, L12: 2400, I14: B4.taxes, I15: B4.insurance, K14: B4.cleaning, L14: B4.turns, H26: "https://www.airbnb.com/rooms/2", I26: 102564, H27: "https://www.airbnb.com/rooms/1", I27: 81594, J27: 3, K27: 8, L27: 403.77,
    M27: 0.7151, N27: 1, O27: 1, P27: 0, V27: "[Location match] 0.6 mi from 1 Test Rd", H28: "", V40: "" };
  const off = Object.entries(want).filter(([a, v]) => at[a] !== v).map(([a, v]) => a + " " + JSON.stringify(at[a]) + " (want " + JSON.stringify(v) + ")");
  ok(!off.length, "values: " + off.join("; "));
  ok(!("I12" in at) && cells.length === 2 + 4 + 30 + 2 + 14 + 2 + 3 + 225, cells.length + " cells, expected 282 (cleaning is a formula)");
  // OPEX amounts and cleaning cost / turns carry their line, so the page can leave the size-driven ones to the tab's formulas.
  const tagged = cells.filter((c) => c.length === 3);
  ok(tagged.length === 16 && tagged.some((c) => c[0] === "I6" && c[2].trim() === "Utilities") && tagged.some((c) => c[0] === "K14" && c[2] === "cleaningCost"), "OPEX cells don't carry their line");
  const sized = (inp) => tagged.filter(([, v, k]) => (k === "cleaningCost" || k === "cleaningTurns" || R.isSizeLine(k)) && !R.followsSize(inp, k, v)).map((c) => c[0]);
  const typedOver = JSON.parse(JSON.stringify(model));
  typedOver.opex.find((x) => x.label === "Utilities").amount = 999;
  const forced = C.sheetCells(TT, typedOver).filter((c) => c.length === 3).filter(([, v, k]) => (k === "cleaningCost" || k === "cleaningTurns" || R.isSizeLine(k)) && !R.followsSize(typedOver, k, v)).map((c) => c[0]);
  ok(!sized(model).length && forced.join() === "I6", "lines sent over the tab's formulas: " + JSON.stringify({ atDefaults: sized(model), afterTypingUtilities: forced }));
  // Typed back into the template, the cells give the same sheet the page shows (Download UW CSV), input row for input row.
  const rows = C.parse(TT).rows.map((r) => r.slice());
  cells.forEach(([a, v]) => { const r = +a.slice(1) - 1, c = a.charCodeAt(0) - 65; rows[r][c] = v; });
  const page = C.parse(C.exportSheet(TT, model)).rows, L = C.locate(page);
  const num = (s) => { const t = C.typed(s); return typeof t === "number" ? Math.round(t * 1e4) / 1e4 : t; };
  const diff = [];
  cells.forEach(([a]) => { const r = +a.slice(1) - 1, c = a.charCodeAt(0) - 65; if (num(rows[r][c]) !== num(page[r][c])) diff.push(a); });
  ok(!diff.length, "cells that differ from the page's sheet: " + diff.join(", "));
  ok([" $ 1,234 ", " $ (5)", " $ -   ", "71.51%", "$403.77", "-$1,000.50", "6", "6.25", "1.3 Million", "1,23", "12/1"].map(C.typed).join("|") === "1234|-5|0|0.7151|403.77|-1000.5|6|6.25|1.3 Million|1,23|12/1", "typed() reads a value wrong");
  console.log("  " + (failures ? "    " : "ok  ") + " " + cells.length + " input cells (A1 -> value) land where the page's Sheet tab has them; no formula cell is written (cleaning, totals, returns, amortization stay formulas); values round-trip");
}

console.log(`\n${failures ? failures + " FAILURE" + (failures === 1 ? "" : "S") : "All " + checks + " checks passed"}.`);
process.exit(failures ? 1 : 0);
