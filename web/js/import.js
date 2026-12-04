// Importing Walmart .xlsx exports (and the old app's store.json), and loading the Excel library
// only when it's needed: it's the biggest file the app uses.

import * as db from "./db.js";
import { normalizeBill } from "./split.js";
import { parseWorkbook, newBill, defaultBillName, sha256Hex } from "./parse.js";
import { $, clone, fail, nextRev, roster, state, toast } from "./core.js";
import { openBill } from "./bill-view.js";
import { enterDetail, showView } from "./layout.js";

let xlsxReady = null;
/** Loads SheetJS (vendor/xlsx.mini.min.js) on first use and resolves to the global XLSX. */
export function loadXLSX() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  return (xlsxReady ||= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "vendor/xlsx.mini.min.js";
    s.onload = () => resolve(window.XLSX);
    s.onerror = () => { xlsxReady = null; s.remove(); reject(new Error("couldn't load the Excel library. Check your connection")); };
    document.head.append(s);
  }));
}

// --------------------------------------------------------------------------- import

export const localDate = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export async function importXlsx(file) {
  const buf = await file.arrayBuffer();
  const hash = await sha256Hex(buf);
  const existing = [...state.bills.values()];
  const byHash = existing.find((b) => b.hash === hash);
  if (byHash) { toast(`${file.name} was already imported`); return byHash.id; }

  let parsed;
  try {
    parsed = parseWorkbook(await loadXLSX(), new Uint8Array(buf));
  } catch (e) {
    toast(`Could not read ${file.name}: ${e.message}`, { error: true });
    return null;
  }
  const orderId = parsed.order["order id"];
  const byOrder = orderId != null && orderId !== "" && existing.find((b) => b.order_id === String(orderId));
  if (byOrder) { toast(`Walmart order ${orderId} was already imported`); return byOrder.id; }

  const bill = newBill(parsed, { source: file.name, hash, people: roster() });
  if (!parsed.order["order date"] && file.lastModified) {
    bill.date = localDate(file.lastModified);
    bill.name = defaultBillName(bill);
  }
  state.bills.set(bill.id, bill);
  await db.saveBill(state.groupId, bill, nextRev());
  toast(`Imported ${bill.items.filter((i) => !i.removed).length} items from ${file.name}`);
  return bill.id;
}

/** One-time move from the old local app: billsplit/data/store.json. */
export async function importStoreJson(file) {
  let store;
  try {
    store = JSON.parse(await file.text());
    if (!store || typeof store.bills !== "object") throw new Error("no \"bills\" in this file");
  } catch (e) {
    toast(`Could not read ${file.name}: ${e.message}`, { error: true });
    return null;
  }
  const existing = [...state.bills.values()];
  const isDup = (b) => existing.some((x) => x.id === b.id || (b.hash && x.hash === b.hash) || (b.order_id && x.order_id === b.order_id));
  const incoming = Object.values(store.bills).filter((b) => b && b.id);
  const fresh = incoming.filter((b) => !isDup(b)).map((b) => normalizeBill(clone(b)));
  if (fresh.length) await db.saveBills(state.groupId, fresh, nextRev());
  const people = (store.people || []).filter((p) => typeof p === "string" && p && !roster().includes(p));
  if (people.length) await db.addPeopleToGroup(state.groupId, people);
  toast(`Imported ${fresh.length} bill(s) from ${file.name}` + (incoming.length > fresh.length ? `, skipped ${incoming.length - fresh.length} already here` : ""));
  return fresh[0]?.id || null;
}

export async function uploadFiles(files) {
  if (!state.groupId) return;
  let lastId = null;
  for (const file of files) {
    const name = file.name.toLowerCase();
    try {
      if (name.endsWith(".xlsx")) lastId = (await importXlsx(file)) || lastId;
      else if (name.endsWith(".json")) lastId = (await importStoreJson(file)) || lastId;
      else toast(`${file.name} is not an .xlsx file`, { error: true });
    } catch (e) {
      fail(`Import of ${file.name} failed`)(e);
    }
  }
  if (lastId) { showView("bills"); openBill(lastId); enterDetail(); }
}

/** File picker and drag-and-drop import. */
export function wireImport() {
  $("#file-input").addEventListener("change", (e) => { uploadFiles([...e.target.files]); e.target.value = ""; });
  // drag & drop anywhere
  let dragDepth = 0;
  const overlay = $("#drop-overlay");
  const canDrop = () => !$("#screen-app").hidden;
  window.addEventListener("dragenter", (e) => { if (canDrop() && e.dataTransfer?.types.includes("Files")) { dragDepth++; overlay.hidden = false; } });
  window.addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; overlay.hidden = true; } });
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    dragDepth = 0;
    overlay.hidden = true;
    if (canDrop() && e.dataTransfer?.files.length) uploadFiles([...e.dataTransfer.files]);
  });
}
