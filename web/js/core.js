// Shared state and small DOM helpers used by every part of the app.

import { computeSplit, normalizeBill, newId } from "./split.js";

export const state = {
  user: null,
  groups: [],          // households the user belongs to
  groupId: null,       // current household
  bills: new Map(),    // id -> bill, as last seen in Firestore
  payments: [],        // money paid back between people (see db.addPayment)
  meta: { revs: {}, updatedBy: {}, approvals: {} },
  billsLoaded: false,
  bill: null,          // currently open bill (local working copy)
  billRev: null,       // rev of the Firestore write state.bill was last synced with
  split: null,         // split computed from state.bill
  filter: "",
  view: "bills",
};


export const CLIENT_ID = newId(8); // tags this tab's writes so their echoes aren't mistaken for remote edits
let writeSeq = 0;
/** A rev for a write from this tab, so its echo from Firestore isn't mistaken for someone else's edit. */
export const nextRev = () => `${CLIENT_ID}:${++writeSeq}`;

export const $ = (sel) => document.querySelector(sel);
export const money = (n) => (n < 0 ? "-" : "") + "$" + Math.abs(n || 0).toFixed(2);
export const fmtNum = (n) => String(Math.round(n * 1000) / 1000);
export const clone = (x) => structuredClone(x);
export const splitOf = (bill) => computeSplit(normalizeBill(clone(bill)));
export const group = () => state.groups.find((g) => g.id === state.groupId) || null;
export const roster = () => group()?.people || [];
export const pref = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k in el && k !== "list") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

let toastTimer;
export function toast(msg, { error = false, action = null } = {}) {
  const t = $("#toast");
  t.replaceChildren(h("span", {}, msg));
  if (action) {
    t.append(h("button", { class: "toast-action", onclick: () => { t.hidden = true; action.fn(); } }, action.label));
  }
  t.className = "toast" + (error ? " error" : "");
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), error || action ? 7000 : 3000);
}

export const fail = (prefix) => (e) => { console.error(e); toast(`${prefix}: ${e.message || e}`, { error: true }); };
