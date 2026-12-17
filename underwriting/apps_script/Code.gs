/**
 * UW Sheets bridge: lets the underwriting pages (Boise, Teton Valley, Flagstaff) create and
 * update tabs in their "<Market> Underwriting Iqbal" Google Sheets.
 *
 * One standalone Apps Script project serves every market. Set it up once:
 *   1. script.google.com > New project, paste this file over Code.gs, save.
 *   2. Project Settings > Script Properties > add UW_KEY = a long random passphrase.
 *   3. Deploy > New deployment > Web app: Execute as "Me", Who has access "Anyone". Authorize.
 *   4. Copy the Web app URL (ends in /exec). On an underwriting page, "Google Sheet > Connect"
 *      asks for the URL and the passphrase; they stay in that browser only.
 * After editing this file, Deploy > Manage deployments > Edit > Version: New version (same URL).
 *
 * What it does (POST, JSON body):
 *   {action:"ping",   key, spreadsheetId}                         -> {ok, title, tabs}
 *   {action:"create", key, spreadsheetId, tab?, address, url, cells:[[A1, value], ...]}
 *        duplicates the Template tab as `tab` (default: the next number), writes the cells,
 *        adds the tab's row to Main_Sheet                         -> {ok, tab, gid}
 *   {action:"update", key, spreadsheetId, tab, cells}             -> {ok, tab, gid}
 * Only the listed input cells are written, and never a cell that holds a formula, so every
 * total and return keeps its own formula; the one exception is a cell sent as [A1, value, true]:
 * an OPEX line the page has typed over, which on the Template is a formula over the OPEX
 * Defaults tab (written as a plain value, as typing over it in the sheet would).
 * Only the spreadsheets in ALLOWED can be touched.
 */
const ALLOWED = {
  "1EgC4HatlsrFwZVyajNlffuAHny5SOfGczfq1DwVDEfE": "Boise Underwriting Iqbal",
  "1pwGaKfDk0potC6nY3vI_94wEcZYsZaoRAM08E8auYHA": "Teton Valley Underwriting Iqbal",
  "16gnKqzsVvPEi9aPtOAEBW9acj8RH3OJ4TREBQU7t_qw": "Flagstaff Underwriting Iqbal",
};
const TEMPLATE = "Template", MAIN = "Main_Sheet", FIRST_TAB = 101, MAIN_FIRST_ROW = 7;

function doGet() { return json_({ ok: true, service: "uw-sheets-bridge" }); }

function doPost(e) {
  let req;
  try { req = JSON.parse((e && e.postData && e.postData.contents) || "{}"); } catch (err) { return json_({ ok: false, error: "Bad request" }); }
  try { return json_(handle_(req)); } catch (err) { return json_({ ok: false, error: String(err && err.message || err) }); }
}

function handle_(req) {
  const key = PropertiesService.getScriptProperties().getProperty("UW_KEY");
  if (!key || req.key !== key) return { ok: false, error: "Wrong or missing passphrase" };
  if (!ALLOWED[req.spreadsheetId]) return { ok: false, error: "This spreadsheet isn't one the bridge serves" };
  const ss = SpreadsheetApp.openById(req.spreadsheetId);
  if (req.action === "ping") return { ok: true, title: ss.getName(), tabs: ss.getSheets().map((s) => s.getName()) };
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    let sh;
    if (req.action === "create") {
      const tpl = ss.getSheetByName(TEMPLATE);
      if (!tpl) return { ok: false, error: "No '" + TEMPLATE + "' tab in " + ss.getName() };
      const name = String(req.tab || nextTab_(ss)).trim();
      if (!/^\d+( \(\d+\))?$/.test(name)) return { ok: false, error: "Tab names are numbers, like 126" };
      if (ss.getSheetByName(name)) return { ok: false, error: "Tab " + name + " already exists" };
      sh = tpl.copyTo(ss).setName(name);
      ss.setActiveSheet(sh);
      ss.moveActiveSheet(ss.getNumSheets());
      write_(sh, req.cells || []);
      mainRow_(ss, name, req.address || "", req.url || "");
    } else if (req.action === "update") {
      sh = ss.getSheetByName(String(req.tab || ""));
      if (!sh) return { ok: false, error: "No tab " + req.tab + " in " + ss.getName() };
      if (sh.getName() === TEMPLATE || sh.getName() === MAIN) return { ok: false, error: "That tab can't be written from the page" };
      write_(sh, req.cells || []);
    } else {
      return { ok: false, error: "Unknown action" };
    }
    SpreadsheetApp.flush();
    return { ok: true, tab: sh.getName(), gid: sh.getSheetId() };
  } finally {
    lock.releaseLock();
  }
}

// The next tab number: one more than the highest numbered tab, else FIRST_TAB.
function nextTab_(ss) {
  const nums = ss.getSheets().map((s) => s.getName()).filter((n) => /^\d+$/.test(n)).map(Number);
  return nums.length ? Math.max.apply(null, nums) + 1 : FIRST_TAB;
}

// Text that Sheets would read as a number, date, percent or formula is written as text.
function cellValue_(v) {
  if (typeof v === "number" || typeof v === "boolean") return v;
  const s = v == null ? "" : String(v);
  return /^\s*[=+\-@]|^\s*[\d$(.,%\/\s:-]+$/.test(s) && s.trim() ? "'" + s : s;
}

// Writes [A1, value] pairs in runs of neighbouring cells per row; a formula cell is skipped unless the pair is [A1, value, true].
function write_(sh, cells) {
  const pos = cells.map((c) => { const m = /^([A-Z]+)(\d+)$/.exec(String(c[0])); if (!m) throw new Error("Bad cell " + c[0]); return { r: +m[2], c: col_(m[1]), v: cellValue_(c[1]), force: c[2] === true }; });
  if (!pos.length) return;
  const maxR = Math.max.apply(null, pos.map((p) => p.r)), maxC = Math.max.apply(null, pos.map((p) => p.c));
  const formulas = sh.getRange(1, 1, maxR, maxC).getFormulas();
  const byRow = {};
  pos.forEach((p) => { if (p.force || !formulas[p.r - 1][p.c - 1]) (byRow[p.r] = byRow[p.r] || []).push(p); });
  Object.keys(byRow).forEach((r) => {
    const ps = byRow[r].sort((a, b) => a.c - b.c);
    let run = [ps[0]];
    const flush = () => { sh.getRange(+r, run[0].c, 1, run.length).setValues([run.map((p) => p.v)]); };
    for (let i = 1; i < ps.length; i++) {
      if (ps[i].c === run[run.length - 1].c + 1) run.push(ps[i]); else { flush(); run = [ps[i]]; }
    }
    flush();
  });
  // The property URL as a link (F3 in the template), as the sheets have it.
  pos.filter((p) => typeof p.v === "string" && /^https?:\/\//.test(p.v)).forEach((p) => {
    sh.getRange(p.r, p.c).setRichTextValue(SpreadsheetApp.newRichTextValue().setText(p.v).setLinkUrl(p.v).build());
  });
}

function col_(letters) { let n = 0; for (let i = 0; i < letters.length; i++) n = n * 26 + letters.charCodeAt(i) - 64; return n; }

// Main_Sheet row for a new tab: A = tab, B = address (linked to the listing), the rest read the tab.
function mainRow_(ss, name, address, url) {
  const main = ss.getSheetByName(MAIN);
  if (!main) return;
  const colA = main.getRange(MAIN_FIRST_ROW, 1, Math.max(1, main.getMaxRows() - MAIN_FIRST_ROW + 1), 1).getValues();
  let r = MAIN_FIRST_ROW;
  for (let i = 0; i < colA.length; i++) { if (String(colA[i][0]).trim() === "") { r = MAIN_FIRST_ROW + i; break; } r = MAIN_FIRST_ROW + i + 1; }
  const tab = (cell) => '=IFERROR(INDIRECT("\'" & A' + r + ' & "\'!' + cell + '"),"")';
  main.getRange(r, 1).setValue("'" + name);
  const b = main.getRange(r, 2);
  if (url) b.setRichTextValue(SpreadsheetApp.newRichTextValue().setText(address || url).setLinkUrl(url).build()); else b.setValue(address);
  main.getRange(r, 3, 1, 12).setFormulas([[
    '=IFERROR(TRIM(MID(B' + r + ', FIND(",", B' + r + ') + 1, FIND(",", B' + r + ', FIND(",", B' + r + ') + 1) - FIND(",", B' + r + ') - 1)),"None")',
    '=IFERROR(REGEXEXTRACT(B' + r + ', ",\\s*([A-Z]{2})\\s+\\d{5}"),"")',
    tab("$F$2"), tab("$D$9"), tab("$D$20"), '=IFERROR((J' + r + '/F' + r + '),"0%")',
    tab("$D$26"), tab("$E$26"), tab("$F$26"), tab("$D$32"), tab("$E$32"), tab("$F$32"),
  ]]);
}

function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
