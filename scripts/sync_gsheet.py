"""
Update the underwriting page from its Google Sheet (underwriting/gsheet.json).

The sheet is the source: one numbered tab per underwritten property ("126", "127 (2)"),
a "Template" tab that new listings start from, and "Main_Sheet", the index. This script
downloads every tab exactly as Google Sheets exports it to CSV (File > Download > CSV), so
the page's Sheet tab shows each tab cell for cell:

  numbered tab "N"      -> underwriting/source_csv/UW'ing - N.csv
  "Template"            -> underwriting/template/UW'ing - template (Google Sheet).csv
  "Main_Sheet"          -> underwriting/main_sheet.csv            (reference only)
  "OPEX Defaults"       -> underwriting/opex_defaults.csv         (OPEX by bedrooms and sqft: the page uses the same tables)
  tab names and ids     -> underwriting/gsheet_tabs.json           (the page links each card to its tab)

A CSV whose tab is gone from the sheet (and any other template file) is moved to
underwriting/archive/<date>/, never deleted. Then it runs scripts/build_underwritten.py.

The sheet must be shared "Anyone with the link: Viewer" (that is how the export is read
without signing in). Run with the same Python as the build:
    python scripts/sync_gsheet.py              # sync, then build (geocodes new addresses)
    python scripts/sync_gsheet.py --offline    # sync, then build without geocoding
    python scripts/sync_gsheet.py --no-build   # sync only
"""
import codecs
import datetime as dt
import json
import re
import shutil
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
UWD = ROOT / "underwriting"
SRC, TPL = UWD / "source_csv", UWD / "template"
CFG = json.loads((UWD / "gsheet.json").read_text())
SID = CFG["spreadsheetId"]
BASE = f"https://docs.google.com/spreadsheets/d/{SID}"
TEMPLATE_FILE = "UW'ing - template (Google Sheet).csv"
UA = {"User-Agent": "uw-sheet-sync/1.0"}


def fetch(url, tries=3):
    for k in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
                return r.read(), r.headers.get("Content-Type", "")
        except Exception as e:  # noqa: BLE001
            if k == tries - 1:
                raise
            print(f"  retry {url} ({e})")
            time.sleep(2 + 3 * k)


def tabs():
    """[(name, gid)] in sheet order, from the sheet's public HTML view."""
    body, ctype = fetch(BASE + "/htmlview")
    html = body.decode("utf-8", "replace")
    found = re.findall(r'items\.push\(\{name: "((?:[^"\\]|\\.)*)", pageUrl: "[^"]*", gid: "(\d+)"', html)
    if not found:
        sys.exit("STOP: couldn't read the tab list. Is the sheet shared 'Anyone with the link: Viewer'? " + BASE)
    return [(codecs.decode(n.encode("latin-1", "backslashreplace"), "unicode_escape"), int(g)) for n, g in found]


def csv_of(gid):
    body, ctype = fetch(f"{BASE}/export?format=csv&gid={gid}")
    if "text/csv" not in ctype:
        sys.exit(f"STOP: tab gid {gid} didn't export as CSV ({ctype}). Is the sheet shared 'Anyone with the link: Viewer'?")
    return body


def file_for(name):
    """'126' -> UW'ing - 126.csv; '127 (2)' and 'Copy of 127' -> UW'ing - 127 (2).csv; anything else -> None."""
    m = re.fullmatch(r"(\d+)(?: \((\d+)\))?", name.strip())
    if m:
        return f"UW'ing - {m.group(1)}" + (f" ({m.group(2)})" if m.group(2) else "") + ".csv"
    m = re.fullmatch(r"Copy of (\d+)", name.strip())
    return f"UW'ing - {m.group(1)} (2).csv" if m else None


def main():
    today = dt.date.today().isoformat()
    arch = UWD / "archive" / today
    print(f"Google Sheet: {CFG.get('title')} ({BASE})")
    listed = tabs()
    out, skipped, wrote = [], [], set()
    for name, gid in listed:
        if name == CFG.get("mainTab", "Main_Sheet"):
            (UWD / "main_sheet.csv").write_bytes(csv_of(gid))
            out.append({"name": name, "gid": gid, "role": "main"})
        elif name == CFG.get("defaultsTab", "OPEX Defaults"):
            (UWD / "opex_defaults.csv").write_bytes(csv_of(gid))
            out.append({"name": name, "gid": gid, "role": "defaults", "file": "opex_defaults.csv"})
        elif name == CFG.get("templateTab", "Template"):
            TPL.mkdir(parents=True, exist_ok=True)
            (TPL / TEMPLATE_FILE).write_bytes(csv_of(gid))
            out.append({"name": name, "gid": gid, "role": "template", "file": TEMPLATE_FILE})
        else:
            f = file_for(name)
            if not f:
                skipped.append(name)
                out.append({"name": name, "gid": gid, "role": "other"})
                continue
            if f in wrote:
                sys.exit(f"STOP: two tabs map to {f}; rename one of them in the sheet")
            SRC.mkdir(parents=True, exist_ok=True)
            data = csv_of(gid)
            old = (SRC / f).read_bytes() if (SRC / f).exists() else None
            (SRC / f).write_bytes(data)
            wrote.add(f)
            out.append({"name": name, "gid": gid, "role": "property", "file": f})
            print(f"  tab {name:>8} -> {f} ({'new' if old is None else 'unchanged' if old == data else 'updated'})")
    # Files whose tab is gone, and templates other than the sheet's, go to the archive.
    moved = []
    for d, keep in ((SRC, wrote), (TPL, {TEMPLATE_FILE})):
        for p in sorted(d.glob("*.csv")):
            if p.name not in keep:
                arch.mkdir(parents=True, exist_ok=True)
                shutil.move(str(p), str(arch / p.name))
                moved.append(p.name)
    (UWD / "gsheet_tabs.json").write_text(json.dumps({"spreadsheetId": SID, "synced": today, "tabs": out}, indent=1) + "\n")
    print(f"{len(wrote)} property tab(s), template, OPEX Defaults and Main_Sheet synced on {today}.")
    if skipped:
        print("Not numbered, so not a property tab (left out): " + ", ".join(skipped))
    if moved:
        print(f"Moved to underwriting/archive/{today}/: " + ", ".join(moved))
    if "--no-build" not in sys.argv:
        cmd = [sys.executable, str(ROOT / "scripts" / "build_underwritten.py")] + (["--offline"] if "--offline" in sys.argv else [])
        sys.exit(subprocess.call(cmd))


if __name__ == "__main__":
    main()
