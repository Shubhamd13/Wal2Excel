"""Local web app for splitting Walmart bills exported by the Wal2Excel extension.

Run:  python3 billsplit/app.py   then open http://127.0.0.1:5050
"""

import hashlib
import io
import json
import os
import re
import threading
import uuid
from datetime import date, datetime
from pathlib import Path

from flask import Flask, abort, jsonify, request, send_file, send_from_directory
from openpyxl import Workbook, load_workbook

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = Path(os.environ.get("BILLSPLIT_DATA_DIR", BASE_DIR / "data"))
DATA_FILE = DATA_DIR / "store.json"
IMPORT_DIR = Path(os.environ.get("BILLSPLIT_IMPORT_DIR", Path.home() / "Downloads")).expanduser()

app = Flask(__name__, static_folder=str(BASE_DIR / "static"), static_url_path="/static")
_lock = threading.Lock()


# --------------------------------------------------------------------------- storage

def _empty_store():
    return {"people": [], "bills": {}}


def load_store():
    if not DATA_FILE.exists():
        return _empty_store()
    with DATA_FILE.open() as f:
        store = json.load(f)
    store.setdefault("people", [])
    store.setdefault("bills", {})
    for bill in store["bills"].values():
        normalize_bill(bill)
    return store


def save_store(store):
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    tmp = DATA_FILE.with_suffix(".tmp")
    with tmp.open("w") as f:
        json.dump(store, f, indent=2)
    tmp.replace(DATA_FILE)  # atomic so a crash never leaves a half-written file


# --------------------------------------------------------------------------- parsing

def parse_money(value):
    if value is None or value == "":
        return 0.0
    if isinstance(value, (int, float)):
        return float(value)
    s = str(value).strip()
    negative = s.startswith("-") or (s.startswith("(") and s.endswith(")"))
    s = re.sub(r"[^0-9.]", "", s)
    amount = float(s) if s else 0.0
    return -amount if negative else amount


def parse_quantity(value):
    """'2' -> (2, '');  '1Final weight 0.4 lbs' -> (1, 'Final weight 0.4 lbs')."""
    if value is None:
        return 1, ""
    if isinstance(value, (int, float)):
        return value, ""
    s = str(value).strip()
    m = re.match(r"^\s*(\d+(?:\.\d+)?)\s*(.*)$", s)
    if not m:
        return 1, s
    num = float(m.group(1))
    return (int(num) if num.is_integer() else num), m.group(2).strip()


UNAVAILABLE_RE = re.compile(r"unavailable|cancel|out of stock|not charged", re.I)


def _sheet_rows(ws):
    """Yield each row as a dict keyed by lower-cased header."""
    rows = ws.iter_rows(values_only=True)
    header = next(rows, None) or ()
    keys = [str(h).strip().lower() if h is not None else None for h in header]
    for row in rows:
        if row and any(v not in (None, "") for v in row):
            yield {k: v for k, v in zip(keys, row) if k}


def _first(row, *names):
    for n in names:
        if row.get(n) not in (None, ""):
            return row[n]
    return None


def _new_item(name, qty, note, price, removed=False, reason=""):
    return {
        "id": uuid.uuid4().hex[:8],
        "name": name,
        "qty": qty,
        "note": note,
        "price": price,
        # shares: None = split equally between everyone on the bill,
        # otherwise {person: count}, e.g. {"Me": 3, "Sam": 4} -> 3/7 and 4/7 of the price.
        "shares": None,
        "removed": removed,
        "removed_reason": reason,
    }


def _rows_to_items(ws, force_removed_reason=None):
    items = []
    for row in _sheet_rows(ws):
        name = _first(row, "product", "item", "name")
        if not name:
            continue
        qty, qty_note = parse_quantity(_first(row, "quantity", "qty"))
        note = "; ".join(n for n in (str(row.get("note") or "").strip(), qty_note) if n)
        reason = force_removed_reason
        if not reason and UNAVAILABLE_RE.search(str(row.get("status") or "")):
            reason = "Unavailable at Walmart (not charged)"
        items.append(_new_item(str(name).strip(), qty, note,
                               round(parse_money(_first(row, "price", "amount", "total")), 2),
                               removed=bool(reason), reason=reason or ""))
    return items


def parse_workbook(data: bytes):
    """Parse a Wal2Excel export.

    v1.1+ exports have an 'Items' sheet (Product, Quantity, Price, Status, Note), an optional
    'Unavailable' sheet, and an 'Order' sheet (Label, Amount, Type) with order info, taxes,
    fees, tip and total. Older exports are a single sheet with Product, Quantity, Price.
    Unavailable items are kept, but start out in the bill's "Removed" list.
    """
    wb = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    names = {ws.title.lower(): ws for ws in wb.worksheets}
    items = _rows_to_items(names.get("items") or wb.worksheets[0])
    if "unavailable" in names:
        items += _rows_to_items(names["unavailable"], "Unavailable at Walmart (not charged)")
    if not any(not i["removed"] for i in items):
        raise ValueError("No items found. Expected a Wal2Excel export with Product and Price columns.")

    order, charges = {}, []
    if "order" in names:
        for row in _sheet_rows(names["order"]):
            label, amount, kind = row.get("label"), row.get("amount"), str(row.get("type") or "").lower()
            if kind == "info":
                order[str(label).strip().lower()] = amount
            elif kind and label is not None:
                charges.append({"label": str(label), "amount": round(parse_money(amount), 2), "type": kind})

    return {"items": items, "order": order, "charges": charges}


# "proportional" = by each person's item subtotal; "shares" = by the charge's own shares
# (everyone equally unless changed).
EXTRA_MODE = {"tax": "proportional", "discount": "proportional", "fee": "shares", "tip": "shares"}


def _new_extra(label, amount, mode):
    return {"id": uuid.uuid4().hex[:8], "label": label, "amount": amount, "mode": mode, "shares": None}


def new_bill(parsed, name, source, file_hash, people):
    order = parsed.get("order") or {}
    charges = parsed.get("charges") or []

    extras = [_new_extra(c["label"], c["amount"], EXTRA_MODE[c["type"]]) for c in charges if c["type"] in EXTRA_MODE]
    if not charges:  # old-format export: give the user blanks to fill in
        extras = [
            _new_extra("Tax", 0.0, "proportional"),
            _new_extra("Delivery / fees", 0.0, "shares"),
            _new_extra("Tip", 0.0, "shares"),
        ]
    elif not any("tip" in e["label"].lower() for e in extras):
        extras.append(_new_extra("Driver tip", 0.0, "shares"))

    totals = {c["type"]: c["amount"] for c in charges if c["type"] in ("subtotal", "total")}
    bill_date = date.today().isoformat()
    if order.get("order date"):
        bill_date = str(order["order date"])[:10]

    return {
        "id": uuid.uuid4().hex[:10],
        "name": name,
        "date": bill_date,
        "created_at": datetime.now().isoformat(timespec="seconds"),
        "source": source,
        "hash": file_hash,
        "order_id": str(order["order id"]) if order.get("order id") else None,
        "walmart": {
            "order_number": order.get("order number"),
            "subtotal": totals.get("subtotal"),
            "total": totals.get("total"),
        },
        "people": list(people),
        "paid_by": people[0] if people else None,
        "settled": False,
        "items": parsed["items"],
        "extras": extras,
    }


def default_bill_name(bill):
    try:
        label = datetime.fromisoformat(bill["date"]).strftime("%b %d")
    except (TypeError, ValueError):
        label = date.today().strftime("%b %d")
    count = sum(1 for i in bill["items"] if not i.get("removed"))
    return f"Walmart {label} ({count} items)"


def _num(x):
    try:
        v = float(x)
    except (TypeError, ValueError):
        return 0.0
    return v if v == v and v > 0 else 0.0  # drop NaN / negatives


def _clean_shares(shares, people):
    """None stays None (= everyone equally); otherwise keep only people on the bill."""
    if shares is None:
        return None
    if isinstance(shares, list):  # very old format: list of names
        return {p: 1 for p in shares if p in people}
    return {p: (int(w) if float(w).is_integer() else w)
            for p, w in ((p, _num(w)) for p, w in dict(shares).items()) if p in people}


def _clean_fixed(fixed, people):
    """{person: dollars} pinned amounts; anything unparsable or for absent people is dropped."""
    out = {}
    for p, v in dict(fixed or {}).items():
        try:
            v = round(float(v), 2)
        except (TypeError, ValueError):
            continue
        if p in people and v == v and abs(v) != float("inf"):
            out[p] = v
    return out or None


def normalize_bill(bill):
    """Bring a bill (possibly saved by an older version, or sent by the browser) to the current shape."""
    people = [p for p in dict.fromkeys(bill.get("people") or []) if p]
    bill["people"] = people
    for item in bill.setdefault("items", []):
        item.setdefault("id", uuid.uuid4().hex[:8])
        if "assigned" in item:  # pre-shares format
            item["shares"] = item.pop("assigned")
        item["shares"] = _clean_shares(item.get("shares"), people)
        item["fixed"] = _clean_fixed(item.get("fixed"), people)
        item["removed"] = bool(item.get("removed"))
        item.setdefault("removed_reason", "")
        item.setdefault("note", "")
    for ex in bill.setdefault("extras", []):
        ex.setdefault("id", uuid.uuid4().hex[:8])
        if ex.get("mode") not in ("proportional", "shares"):
            ex["mode"] = "shares"  # old "equal"
        ex["shares"] = _clean_shares(ex.get("shares"), people)
        ex["fixed"] = _clean_fixed(ex.get("fixed"), people)
    if bill.get("paid_by") and bill["paid_by"] not in people:  # payer was removed from the bill
        bill["paid_by"] = people[0] if people else None
    bill.setdefault("walmart", {})
    return bill


# --------------------------------------------------------------------------- split math

def _to_cents(x):
    return int(round(float(x or 0) * 100))


def _distribute(total_cents, weights):
    """Split total_cents across keys by weight; leftover pennies go to the largest remainders
    so the parts always add up exactly to total_cents."""
    weights = {k: w for k, w in weights.items() if w > 0}
    if not weights or total_cents == 0:
        return {}
    wsum = sum(weights.values())
    raw = {k: total_cents * w / wsum for k, w in weights.items()}
    parts = {k: int(v // 1) if total_cents >= 0 else -int((-v) // 1) for k, v in raw.items()}
    leftover = total_cents - sum(parts.values())
    step = 1 if leftover > 0 else -1
    order = sorted(raw, key=lambda k: abs(raw[k] - parts[k]), reverse=True)
    for k in order[: abs(leftover)]:
        parts[k] += step
    return parts


def share_weights(shares, people):
    if shares is None:
        return {p: 1.0 for p in people}
    return {p: _num(w) for p, w in shares.items() if p in people and _num(w) > 0}


def split_row(cents, weights, fixed, people):
    """Split one item/charge.

    `fixed` pins exact dollar amounts for some people (e.g. {"Sam": 1.00}); whatever is left
    is split between everyone else by `weights`. Returns (parts_in_cents, leftover_cents):
    leftover > 0 means money nobody is paying for, < 0 means fixed amounts exceed the price.
    """
    fixed_c = {p: _to_cents(v) for p, v in (fixed or {}).items() if p in people}
    parts = dict(fixed_c)
    rest = cents - sum(fixed_c.values())
    flexible = {p: w for p, w in weights.items() if p not in fixed_c}
    # Only spread the remainder if it has the same sign as the row (no negative shares for a
    # positive price because someone was pinned too high).
    if rest and flexible and (rest > 0) == (cents >= 0):
        for p, c in _distribute(rest, flexible).items():
            parts[p] = parts.get(p, 0) + c
        rest = 0
    return parts, rest


def compute_split(bill):
    people = bill.get("people", [])
    sub = {p: 0 for p in people}
    extras = {p: 0 for p in people}
    item_shares, extra_shares, leftovers = {}, {}, {}
    active = [i for i in bill.get("items", []) if not i.get("removed")]

    for item in active:
        cents = _to_cents(item.get("price"))
        parts, left = split_row(cents, share_weights(item.get("shares"), people), item.get("fixed"), people)
        if left:
            leftovers[item["id"]] = left
        item_shares[item["id"]] = {p: c / 100 for p, c in parts.items()}
        for p, c in parts.items():
            sub[p] += c

    for ex in bill.get("extras", []):
        cents = _to_cents(ex.get("amount"))
        weights = share_weights(ex.get("shares"), people)
        if ex.get("mode") == "proportional":
            weights = {p: sub[p] for p in weights if sub[p] > 0} or weights
        parts, left = split_row(cents, weights, ex.get("fixed"), people)
        if left:
            leftovers[ex["id"]] = left
        extra_shares[ex["id"]] = {p: c / 100 for p, c in parts.items()}
        for p, c in parts.items():
            extras[p] += c

    items_total = sum(_to_cents(i.get("price")) for i in active)
    extras_total = sum(_to_cents(e.get("amount")) for e in bill.get("extras", []))
    paid_by = bill.get("paid_by")

    per_person = []
    for p in people:
        total = sub[p] + extras[p]
        per_person.append({
            "name": p,
            "subtotal": sub[p] / 100,
            "extras": extras[p] / 100,
            "total": total / 100,
            "owes": 0 if p == paid_by else total / 100,
        })

    return {
        "items_total": items_total / 100,
        "extras_total": extras_total / 100,
        "grand_total": (items_total + extras_total) / 100,
        "unassigned": sum(c for c in leftovers.values() if c > 0) / 100,
        "over_assigned": -sum(c for c in leftovers.values() if c < 0) / 100,
        "leftovers": {k: c / 100 for k, c in leftovers.items()},
        "per_person": per_person,
        "item_shares": item_shares,
        "extra_shares": extra_shares,
    }


def compute_balances(store):
    """Net balance per person across all unsettled bills (+ = is owed money)."""
    net = {}
    for bill in store["bills"].values():
        if bill.get("settled") or not bill.get("paid_by"):
            continue
        split = compute_split(bill)
        payer = bill["paid_by"]
        for row in split["per_person"]:
            if row["name"] == payer:
                continue
            cents = _to_cents(row["total"])
            net[row["name"]] = net.get(row["name"], 0) - cents
            net[payer] = net.get(payer, 0) + cents

    # Greedy settle-up: match biggest debtor with biggest creditor.
    debtors = sorted([[p, -c] for p, c in net.items() if c < 0], key=lambda x: -x[1])
    creditors = sorted([[p, c] for p, c in net.items() if c > 0], key=lambda x: -x[1])
    transfers = []
    i = j = 0
    while i < len(debtors) and j < len(creditors):
        amt = min(debtors[i][1], creditors[j][1])
        transfers.append({"from": debtors[i][0], "to": creditors[j][0], "amount": amt / 100})
        debtors[i][1] -= amt
        creditors[j][1] -= amt
        if debtors[i][1] == 0:
            i += 1
        if creditors[j][1] == 0:
            j += 1

    return {
        "net": [{"name": p, "amount": c / 100} for p, c in sorted(net.items(), key=lambda x: -x[1])],
        "transfers": transfers,
    }


def bill_summary(bill):
    split = compute_split(bill)
    return {
        "id": bill["id"],
        "name": bill["name"],
        "date": bill.get("date"),
        "settled": bill.get("settled", False),
        "paid_by": bill.get("paid_by"),
        "item_count": sum(1 for i in bill.get("items", []) if not i.get("removed")),
        "grand_total": split["grand_total"],
    }


def bill_response(bill):
    return {"bill": bill, "split": compute_split(bill)}


# --------------------------------------------------------------------------- routes

@app.get("/")
def index():
    return send_from_directory(app.static_folder, "index.html")


@app.get("/api/state")
def get_state():
    store = load_store()
    bills = sorted(store["bills"].values(), key=lambda b: (b.get("date") or "", b.get("created_at") or ""), reverse=True)
    return jsonify({
        "people": store["people"],
        "bills": [bill_summary(b) for b in bills],
        "import_dir": str(IMPORT_DIR),
    })


@app.put("/api/people")
def put_people():
    people = request.get_json(force=True).get("people", [])
    people = [str(p).strip() for p in people if str(p).strip()]
    with _lock:
        store = load_store()
        store["people"] = list(dict.fromkeys(people))
        save_store(store)
    return jsonify({"people": store["people"]})


def _import_bytes(store, data, filename, name=None, fallback_date=None):
    file_hash = hashlib.sha256(data).hexdigest()
    for b in store["bills"].values():
        if b.get("hash") == file_hash:
            return b, False
    parsed = parse_workbook(data)
    order_id = parsed["order"].get("order id")
    if order_id:
        for b in store["bills"].values():
            if b.get("order_id") == str(order_id):
                return b, False  # same Walmart order exported again
    bill = new_bill(parsed, "", filename, file_hash, store["people"])
    if fallback_date and not parsed["order"].get("order date"):
        bill["date"] = fallback_date
    bill["name"] = name or default_bill_name(bill)
    store["bills"][bill["id"]] = bill
    return bill, True


@app.post("/api/bills")
def upload_bill():
    f = request.files.get("file")
    if not f:
        abort(400, "No file uploaded")
    data = f.read()
    with _lock:
        store = load_store()
        try:
            bill, created = _import_bytes(store, data, f.filename, request.form.get("name") or None)
        except Exception as e:  # noqa: BLE001 - surface parse errors to the UI
            return jsonify({"error": f"Could not read {f.filename}: {e}"}), 400
        save_store(store)
    return jsonify({**bill_response(bill), "created": created})


@app.post("/api/import-downloads")
def import_downloads():
    """Pick up any Wal2Excel exports sitting in the import folder."""
    if not IMPORT_DIR.is_dir():
        return jsonify({"error": f"Import folder not found: {IMPORT_DIR}"}), 400
    files = {*IMPORT_DIR.glob("ExtractedData*.xlsx"), *IMPORT_DIR.glob("Walmart-Order-*.xlsx")}
    files = sorted(files, key=lambda p: p.stat().st_mtime)
    imported, skipped, errors = [], 0, []
    with _lock:
        store = load_store()
        for path in files:
            try:
                mtime = datetime.fromtimestamp(path.stat().st_mtime).date().isoformat()
                bill, created = _import_bytes(store, path.read_bytes(), path.name, fallback_date=mtime)
                if created:
                    imported.append(bill["id"])
                else:
                    skipped += 1
            except Exception as e:  # noqa: BLE001
                errors.append(f"{path.name}: {e}")
        save_store(store)
    return jsonify({"imported": imported, "skipped": skipped, "errors": errors, "scanned": len(files)})


@app.post("/api/bills/blank")
def blank_bill():
    with _lock:
        store = load_store()
        bill = new_bill({"items": []}, "New bill", None, None, store["people"])
        store["bills"][bill["id"]] = bill
        save_store(store)
    return jsonify(bill_response(bill))


@app.get("/api/bills/<bill_id>")
def get_bill(bill_id):
    bill = load_store()["bills"].get(bill_id) or abort(404)
    return jsonify(bill_response(bill))


EDITABLE = {"name", "date", "people", "paid_by", "settled", "items", "extras"}


@app.put("/api/bills/<bill_id>")
def put_bill(bill_id):
    patch = request.get_json(force=True)
    with _lock:
        store = load_store()
        bill = store["bills"].get(bill_id) or abort(404)
        for k, v in patch.items():
            if k in EDITABLE:
                bill[k] = v
        normalize_bill(bill)
        # New names typed on a bill join the roster for future bills.
        for p in bill["people"]:
            if p not in store["people"]:
                store["people"].append(p)
        save_store(store)
    return jsonify(bill_response(bill))


@app.delete("/api/bills/<bill_id>")
def delete_bill(bill_id):
    with _lock:
        store = load_store()
        store["bills"].pop(bill_id, None) or abort(404)
        save_store(store)
    return jsonify({"ok": True})


@app.get("/api/balances")
def balances():
    return jsonify(compute_balances(load_store()))


@app.get("/api/bills/<bill_id>/export.xlsx")
def export_bill(bill_id):
    bill = load_store()["bills"].get(bill_id) or abort(404)
    split = compute_split(bill)
    people = bill["people"]

    wb = Workbook()
    ws = wb.active
    ws.title = "Items"
    ws.append(["Product", "Qty", "Price"] + people)
    for item in bill["items"]:
        if item.get("removed"):
            continue
        shares = split["item_shares"].get(item["id"], {})
        ws.append([item["name"], item["qty"], item["price"]] + [shares.get(p, 0) for p in people])
    for ex in bill["extras"]:
        if ex.get("amount"):
            shares = split["extra_shares"].get(ex["id"], {})
            ws.append([ex["label"], None, ex["amount"]] + [shares.get(p, 0) for p in people])

    ws2 = wb.create_sheet("Summary")
    ws2.append(["Person", "Items", "Tax & fees", "Total", f"Owes {bill.get('paid_by') or ''}".strip()])
    for row in split["per_person"]:
        ws2.append([row["name"], row["subtotal"], row["extras"], row["total"], row["owes"]])
    ws2.append([])
    ws2.append(["Bill total", None, None, split["grand_total"]])

    for sheet in (ws, ws2):
        sheet.column_dimensions["A"].width = 60 if sheet is ws else 18
        for r in sheet.iter_rows(min_row=2):
            for c in r[1:]:
                if isinstance(c.value, float):
                    c.number_format = '"$"#,##0.00'

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    safe = re.sub(r"[^A-Za-z0-9 _.-]", "", bill["name"]).strip() or "bill"
    return send_file(buf, as_attachment=True, download_name=f"{safe} - split.xlsx",
                     mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5050))
    print(f"Bill splitter running at http://127.0.0.1:{port}  (data: {DATA_FILE})")
    app.run(host="127.0.0.1", port=port, debug=bool(os.environ.get("DEBUG")))
