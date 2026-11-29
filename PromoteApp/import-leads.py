"""Import Typingo outreach leads from the Excel sheet into data/leads.json.

Usage:
    python import-leads.py [path-to-xlsx]

Defaults to ~/Downloads/Typingo_Sharjah_Typing_Center_Leads.xlsx.
Only "Mobile (WhatsApp)" numbers are imported; landlines can't receive WhatsApp.
Re-running is safe: outreach status already recorded in data/state.json is kept.
"""
import json
import re
import sys
from pathlib import Path

import openpyxl

HERE = Path(__file__).resolve().parent
DEFAULT_XLSX = Path.home() / "Downloads" / "Typingo_Sharjah_Typing_Center_Leads.xlsx"
OUT = HERE / "data" / "leads.json"


def normalize_phone(raw):
    digits = re.sub(r"\D", "", str(raw or ""))
    if digits.startswith("00"):
        digits = digits[2:]
    if digits.startswith("0"):          # local format 05x... -> 9715x...
        digits = "971" + digits[1:]
    return digits if re.fullmatch(r"9715\d{8}", digits) else None


def main():
    src = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_XLSX
    wb = openpyxl.load_workbook(src, read_only=True, data_only=True)
    ws = wb["Typing Centers"]
    rows = ws.iter_rows(values_only=True)
    header = [str(h or "").strip() for h in next(rows)]
    col = {name: i for i, name in enumerate(header)}

    # Contacts added by hand (e.g. your own test number) survive a re-import
    try:
        manual = [l for l in json.loads(OUT.read_text(encoding="utf-8")) if l.get("manual")]
    except (FileNotFoundError, ValueError):
        manual = []
    leads, seen, skipped = list(manual), {l["phone"] for l in manual}, 0
    for r in rows:
        if not r or not r[col["Typing Center"]]:
            continue
        phone = normalize_phone(r[col["Phone"]])
        if not phone or "mobile" not in str(r[col["Phone Type"]] or "").lower():
            skipped += 1
            continue
        if phone in seen:                # same owner listed twice -> message once
            skipped += 1
            continue
        seen.add(phone)
        leads.append({
            "id": phone,
            "name": str(r[col["Typing Center"]]).strip(),
            "area": str(r[col["Area"]] or "").strip(),
            "phone": phone,
            "display_phone": str(r[col["Phone"]]).strip(),
            "rating": r[col["Google Rating"]],
            "reviews": r[col["Reviews"]],
            "address": str(r[col["Address"]] or "").strip(),
        })

    OUT.parent.mkdir(exist_ok=True)
    OUT.write_text(json.dumps(leads, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"Imported {len(leads)} WhatsApp leads -> {OUT}  (skipped {skipped}: landline/no phone/duplicate)")


if __name__ == "__main__":
    main()
