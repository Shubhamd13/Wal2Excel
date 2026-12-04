// Turn a Wal2Excel .xlsx export into a CartSplit bill. Ported from billsplit/app.py.
// `XLSX` (SheetJS) is passed in so this module also runs under Node for tests.

import { newId } from "./split.js";

export function parseMoney(value) {
  if (value === null || value === undefined || value === "") return 0;
  if (typeof value === "number") return value;
  const s = String(value).trim();
  const negative = s.startsWith("-") || (s.startsWith("(") && s.endsWith(")"));
  const digits = s.replace(/[^0-9.]/g, "");
  const amount = digits ? parseFloat(digits) || 0 : 0;
  return negative ? -amount : amount;
}

/** '2' -> [2, ''];  '1Final weight 0.4 lbs' -> [1, 'Final weight 0.4 lbs']. */
export function parseQuantity(value) {
  if (value === null || value === undefined) return [1, ""];
  if (typeof value === "number") return [value, ""];
  const s = String(value).trim();
  const m = s.match(/^\s*(\d+(?:\.\d+)?)\s*([\s\S]*)$/);
  if (!m) return [1, s];
  return [Number(m[1]), m[2].trim()];
}

const round2 = (x) => Math.round(x * 100) / 100;
const UNAVAILABLE_RE = /unavailable|cancel|out of stock|not charged/i;
const UNAVAILABLE_REASON = "Unavailable at Walmart (not charged)";
const blank = (v) => v === null || v === undefined || v === "";

/** Each row as an object keyed by lower-cased header; fully blank rows are skipped. */
function sheetRows(XLSX, ws) {
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null, blankrows: false });
  const keys = (rows[0] || []).map((h) => (blank(h) ? null : String(h).trim().toLowerCase()));
  const out = [];
  for (const row of rows.slice(1)) {
    if (!row.some((v) => !blank(v))) continue;
    const obj = {};
    keys.forEach((k, i) => { if (k && !(k in obj)) obj[k] = row[i] ?? null; });
    out.push(obj);
  }
  return out;
}

function first(row, ...names) {
  for (const n of names) if (!blank(row[n])) return row[n];
  return null;
}

export function newItem(name, qty, note, price, removed = false, reason = "") {
  return { id: newId(), name, qty, note, price, shares: null, fixed: null, removed, removed_reason: reason };
}

function rowsToItems(XLSX, ws, forceReason = null) {
  const items = [];
  for (const row of sheetRows(XLSX, ws)) {
    const name = first(row, "product", "item", "name");
    if (blank(name)) continue;
    const [qty, qtyNote] = parseQuantity(first(row, "quantity", "qty"));
    const note = [String(row.note ?? "").trim(), qtyNote].filter(Boolean).join("; ");
    let reason = forceReason;
    if (!reason && UNAVAILABLE_RE.test(String(row.status ?? ""))) reason = UNAVAILABLE_REASON;
    items.push(newItem(String(name).trim(), qty, note, round2(parseMoney(first(row, "price", "amount", "total"))), !!reason, reason || ""));
  }
  return items;
}

/**
 * Parse a Wal2Excel export (ArrayBuffer / Uint8Array).
 * v1.1+ exports have an 'Items' sheet (Product, Quantity, Price, Status, Note), an optional
 * 'Unavailable' sheet, and an 'Order' sheet (Label, Amount, Type). Older exports are a single
 * sheet with Product, Quantity, Price. Unavailable items start out in the "Removed" list.
 */
export function parseWorkbook(XLSX, data) {
  const wb = XLSX.read(data, { type: "array" });
  const sheets = Object.fromEntries(wb.SheetNames.map((n) => [n.toLowerCase(), wb.Sheets[n]]));
  let items = rowsToItems(XLSX, sheets.items || wb.Sheets[wb.SheetNames[0]]);
  if (sheets.unavailable) items = items.concat(rowsToItems(XLSX, sheets.unavailable, UNAVAILABLE_REASON));
  if (!items.some((i) => !i.removed)) {
    throw new Error("No items found. Expected a Wal2Excel export with Product and Price columns.");
  }

  const order = {}, charges = [];
  if (sheets.order) {
    for (const row of sheetRows(XLSX, sheets.order)) {
      const label = row.label, amount = row.amount, kind = String(row.type ?? "").toLowerCase();
      if (kind === "info") order[String(label).trim().toLowerCase()] = amount;
      else if (kind && !blank(label)) charges.push({ label: String(label), amount: round2(parseMoney(amount)), type: kind });
    }
  }
  return { items, order, charges };
}

// "proportional" = by each person's item subtotal; "shares" = by the charge's own shares.
const EXTRA_MODE = { tax: "proportional", discount: "proportional", fee: "shares", tip: "shares" };
const newExtra = (label, amount, mode) => ({ id: newId(), label, amount, mode, shares: null, fixed: null });

const localISODate = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export function newBill(parsed, { name = "", source = null, hash = null, people = [] } = {}) {
  const order = parsed.order || {};
  const charges = parsed.charges || [];

  let extras = charges.filter((c) => c.type in EXTRA_MODE).map((c) => newExtra(c.label, c.amount, EXTRA_MODE[c.type]));
  if (!charges.length) {
    // Old-format export: give the user blanks to fill in.
    extras = [newExtra("Tax", 0, "proportional"), newExtra("Delivery / fees", 0, "shares"), newExtra("Tip", 0, "shares")];
  } else if (!extras.some((e) => e.label.toLowerCase().includes("tip"))) {
    extras.push(newExtra("Driver tip", 0, "shares"));
  }

  const totals = {};
  for (const c of charges) if (c.type === "subtotal" || c.type === "total") totals[c.type] = c.amount;

  const bill = {
    id: newId(10),
    name,
    date: !blank(order["order date"]) ? String(order["order date"]).slice(0, 10) : localISODate(),
    created_at: new Date().toISOString().slice(0, 19),
    source,
    hash,
    order_id: !blank(order["order id"]) ? String(order["order id"]) : null,
    walmart: {
      order_number: blank(order["order number"]) ? null : String(order["order number"]),
      subtotal: totals.subtotal ?? null,
      total: totals.total ?? null,
    },
    people: [...people],
    paid_by: people[0] || null,
    settled: false,
    items: parsed.items || [],
    extras,
  };
  if (!bill.name) bill.name = defaultBillName(bill);
  return bill;
}

export function defaultBillName(bill) {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(bill.date || "") ? new Date(bill.date + "T00:00:00") : new Date();
  const label = d.toLocaleDateString("en-US", { month: "short", day: "2-digit" });
  const count = (bill.items || []).filter((i) => !i.removed).length;
  return `Walmart ${label} (${count} items)`;
}

export async function sha256Hex(data) {
  const buf = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}
