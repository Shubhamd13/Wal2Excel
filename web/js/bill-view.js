// The bill editor: bill list, items and charges tables, totals, and saving edits to Firestore.
//
// Items and extra charges share one model:
//   obj.shares = null              -> split equally between everyone on the bill
//   obj.shares = { Me: 3, Sam: 4 } -> Me pays 3/7, Sam pays 4/7 (0 = not included)
//   obj.ratio  = true              -> show count inputs instead of on/off toggles
//   obj.fixed  = { Sam: 1 }        -> Sam pays exactly $1; the rest is split by shares
//
// The page's copy of the open bill (state.bill) is the source of truth while editing. Every
// change is written to Firestore (debounced for typing). Edits from other household members
// arrive through a live listener and replace state.bill when this tab isn't mid-edit.

import * as db from "./db.js";
import { normalizeBill, billSummary, computeSplit, newId } from "./split.js";
import { accountOf, billSig, sigChanges } from "./approval.js";
import { newBill } from "./parse.js";
import { downloadSplitWorkbook } from "./export.js";
import { $, CLIENT_ID, clone, fail, fmtNum, group, h, money, nextRev, roster, splitOf, state, toast } from "./core.js";
import {
  approvalFor, billLine, maybeAskWhoAmI, myPerson, openWhoAmI, renderBadges, renderBalances, waitingText,
} from "./balances.js";
import { enterDetail, phone, showDetail, showView } from "./layout.js";
import { loadXLSX } from "./import.js";

export function onBills(bills, meta) {
  state.bills = new Map(bills.map((b) => [b.id, b]));
  state.meta = meta;
  const first = !state.billsLoaded;
  state.billsLoaded = true;

  if (first) {
    const m = location.hash.match(/^#b=(.+)$/);
    const id = m && state.bills.has(m[1]) ? m[1] : sortedBills()[0]?.id;
    if (id) openBill(id); else { renderSidebar(); renderBill(); }
    if (m && id === m[1]) showDetail(true); // a link to a bill opens straight into it on a phone
    maybeAskWhoAmI(); // bills are loaded, so their names can be offered
    return;
  }

  if (state.bill) {
    const remote = state.bills.get(state.bill.id);
    const rev = meta.revs[state.bill.id] || "";
    if (!remote) {
      state.bill = null;
      renderBill();
      toast("This bill was deleted by someone in your household.");
    } else if (rev !== state.billRev && !rev.startsWith(CLIENT_ID + ":") && !saveTimer) {
      // Someone else changed the open bill. Don't yank the form out from under the cursor:
      // apply it once focus leaves the bill's inputs.
      remoteWaiting = true;
      applyRemoteIfIdle();
    }
    renderApproval(); // approvals change without the bill's rev changing
  }
  renderSidebar();
  if (state.view === "balances") renderBalances();
}

let remoteWaiting = false;
export function applyRemoteIfIdle() {
  if (!remoteWaiting || !state.bill || saveTimer) return;
  const a = document.activeElement;
  if (a && a.id !== "item-filter" && a.closest?.("#bill-view") && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) return;
  remoteWaiting = false;
  const remote = state.bills.get(state.bill.id);
  if (!remote) return;
  state.bill = clone(remote);
  state.billRev = state.meta.revs[remote.id] || null;
  renderBill();
}

export function openBill(id) {
  flushSave();
  const bill = state.bills.get(id);
  if (!bill) return;
  state.bill = clone(bill);
  state.billRev = state.meta.revs[id] || null;
  remoteWaiting = false;
  state.filter = "";
  $("#item-filter").value = "";
  history.replaceState(null, "", `#b=${id}`);
  renderSidebar();
  renderBill();
}

// --------------------------------------------------------------------------- saving

let saveTimer = null;
// (write revs come from nextRev() in core.js)

export function saveNow({ rerender = false } = {}) {
  clearTimeout(saveTimer);
  saveTimer = null;
  if (!state.bill || !state.groupId) return;
  if (rerender) renderBill(); // show structural changes immediately
  const bill = normalizeBill(clone(state.bill));
  state.bills.set(bill.id, bill);
  state.billRev = nextRev();
  db.saveBill(state.groupId, bill, state.billRev).catch(fail("Save failed"));
  // New names typed on a bill join the household's roster for future bills.
  const added = bill.people.filter((p) => !roster().includes(p));
  if (added.length) db.addPeopleToGroup(state.groupId, added).catch(fail("Could not update people"));
  renderSidebar();
  renderComputed();
}

export function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveNow(), 400);
}

export function flushSave() {
  if (saveTimer) saveNow();
}

// --------------------------------------------------------------------------- share model


export function weightOf(obj, person) {
  if (obj.shares == null) return 1;
  return Number(obj.shares[person]) || 0;
}

export const isFixed = (obj, person) => obj.fixed != null && obj.fixed[person] != null;
export const isOn = (obj, person) => isFixed(obj, person) || weightOf(obj, person) > 0;

export function countMode(obj) {
  if (obj.mode === "proportional") return false; // proportional charges only pick who's included
  if (obj.ratio) return true;
  return obj.shares != null && Object.values(obj.shares).some((w) => w !== 0 && w !== 1);
}

export function setWeight(obj, person, w) {
  const people = state.bill.people;
  if (obj.shares == null) obj.shares = Object.fromEntries(people.map((p) => [p, 1]));
  obj.shares[person] = w;
  // In simple on/off mode, "everyone on" is stored as null so newly added people are included too.
  if (!countMode(obj) && people.every((p) => weightOf(obj, p) === 1)) obj.shares = null;
}

export function setFixed(obj, person, amount) {
  if (amount == null) {
    if (obj.fixed) delete obj.fixed[person];
    if (obj.fixed && !Object.keys(obj.fixed).length) obj.fixed = null;
  } else {
    obj.fixed = { ...(obj.fixed || {}), [person]: amount };
  }
}

export function setEqual(obj) {
  obj.shares = null;
  obj.ratio = false;
  obj.fixed = null;
  saveNow({ rerender: true });
}

export function toggleCountMode(obj) {
  const people = state.bill.people;
  if (countMode(obj)) {
    obj.ratio = false;
    obj.shares = Object.fromEntries(people.map((p) => [p, weightOf(obj, p) > 0 ? 1 : 0]));
    if (people.every((p) => obj.shares[p] === 1)) obj.shares = null;
  } else {
    obj.ratio = true;
    obj.shares = Object.fromEntries(people.map((p) => [p, weightOf(obj, p)]));
  }
  saveNow({ rerender: true });
}

export function togglePerson(obj, person) {
  if (isOn(obj, person)) {
    setFixed(obj, person, null);
    setWeight(obj, person, 0);
  } else {
    setWeight(obj, person, 1);
  }
  renderComputed();
  saveNow();
}

// One cell per person: name (click = include/exclude), an optional count box ("By count"),
// and the dollar amount, which can be typed over to pin an exact amount for that person.
export function shareCell(obj, person) {
  const counting = countMode(obj);
  return h("td", { class: "sh" },
    h("div", { class: "share", "data-person": person },
      h("button", { class: "s-name", title: `Include / exclude ${person}`, onclick: () => togglePerson(obj, person) }, person),
      counting
        ? h("input", {
            class: "s-count", type: "number", min: "0", step: "any", value: fmtNum(weightOf(obj, person)),
            title: `How many parts ${person} pays for`,
            onfocus: (e) => e.target.select(),
            oninput: (e) => {
              setWeight(obj, person, Math.max(0, Number(e.target.value) || 0));
              renderComputed();
              saveSoon();
            },
          })
        : null,
      h("div", { class: "s-amt-wrap" },
        h("span", { class: "s-cur" }, "$"),
        h("input", {
          class: "s-amt", type: "text", inputMode: "decimal", placeholder: "—",
          title: `Type an amount to make ${person} pay exactly that; the rest is split between the others`,
          onfocus: (e) => e.target.select(),
          oninput: (e) => {
            const txt = e.target.value.trim();
            const v = parseFloat(txt.replace(/[^0-9.-]/g, ""));
            if (txt === "") setFixed(obj, person, null);
            else if (!isNaN(v)) setFixed(obj, person, Math.round(v * 100) / 100);
            renderComputed();
            saveSoon();
          },
          onkeydown: (e) => { if (e.key === "Enter") e.target.blur(); },
          onblur: () => renderComputed(),
        }),
        h("button", {
          class: "s-unpin", title: "Remove the fixed amount (go back to the share)",
          onclick: () => { setFixed(obj, person, null); renderComputed(); saveNow(); },
        }, "×")
      )
    )
  );
}

export function shareActions(obj, { allowCount = true } = {}) {
  const isEqual = obj.shares == null && obj.fixed == null;
  return [
    h("button", { class: "btn small" + (isEqual ? " active" : ""), title: "Split equally between everyone (clears counts and fixed amounts)", onclick: () => setEqual(obj) }, "Equal"),
    allowCount
      ? h("button", {
          class: "btn small" + (countMode(obj) ? " active" : ""),
          title: "Split by count, e.g. 3 apples for you and 4 for Sam",
          onclick: () => toggleCountMode(obj),
        }, "By count")
      : null,
  ];
}

export const totalCells = (prefix) => state.bill.people.map((p) => h("td", { class: "tot", "data-total": `${prefix}:${p}`, "data-label": p }, ""));
// --------------------------------------------------------------------------- items & charges tables

export const activeItems = () => state.bill.items.filter((i) => !i.removed);

export function visibleItems() {
  const f = state.filter.trim().toLowerCase();
  return activeItems().filter((i) => !f || i.name.toLowerCase().includes(f));
}

export function renderItems() {
  const b = state.bill;
  const head = h("tr", {},
    h("th", {}, "Item"),
    h("th", {}, "Qty"),
    h("th", {}, "Price"),
    ...b.people.map((p) =>
      h("th", { class: "p-head" }, h("button", { class: "col-toggle", title: `Toggle ${p} on all shown items`, onclick: () => toggleColumn(p) }, p))
    ),
    h("th", {}, "Split")
  );

  const rows = activeItems().map((item) =>
    h("tr", { "data-row": `item:${item.id}` },
      h("td", { class: "name" },
        // A textarea so long product names wrap instead of being cut off. It stays one line of
        // data: Enter finishes editing, and pasted line breaks become spaces.
        h("textarea", {
          class: "name-input", rows: 1, value: item.name, "aria-label": "Item name",
          oninput: (e) => {
            const v = e.target.value.replace(/\s*\n\s*/g, " ");
            if (v !== e.target.value) e.target.value = v;
            item.name = v;
            fitHeight(e.target);
            saveSoon();
          },
          onkeydown: (e) => { if (e.key === "Enter") { e.preventDefault(); e.target.blur(); } },
        }),
        item.note ? h("div", { class: "note" }, item.note) : null,
        h("div", { class: "count-hint" })
      ),
      h("td", { class: "qty", "data-label": "Qty" },
        h("input", { type: "number", min: "0", step: "any", value: item.qty, oninput: (e) => { item.qty = Number(e.target.value); renderComputed(); saveSoon(); } })
      ),
      h("td", { class: "price", "data-label": "Price" },
        h("input", { type: "number", step: "0.01", inputMode: "decimal", value: item.price, oninput: (e) => { item.price = Number(e.target.value) || 0; saveSoon(); } })
      ),
      ...b.people.map((p) => shareCell(item, p)),
      h("td", { class: "row-actions" },
        ...shareActions(item),
        h("button", { class: "icon-btn", title: "Remove item (can be restored)", onclick: () => removeItem(item) }, "×")
      )
    )
  );

  const foot = h("tr", { class: "total-row" },
    h("td", {}, "Items total"),
    h("td", {}),
    h("td", { class: "tot", "data-total": "items:all", "data-label": "All" }, ""),
    ...totalCells("items"),
    h("td", {})
  );
  $("#items-table").replaceChildren(h("thead", {}, head), h("tbody", {}, rows), h("tfoot", {}, foot));
  applyFilter();
}

export function applyFilter() {
  const visible = new Set(visibleItems().map((i) => `item:${i.id}`));
  document.querySelectorAll("#items-table tbody tr").forEach((tr) => {
    tr.classList.toggle("hidden", !visible.has(tr.dataset.row));
  });
  fitNameHeights(); // rows that were hidden had no height to measure
}

/** Grows a textarea to fit its text (browsers without CSS `field-sizing: content`). */
export function fitHeight(el) {
  if (!el.offsetParent) return; // hidden: measure when it's shown
  el.style.height = "auto";
  el.style.height = el.scrollHeight + 2 + "px"; // + top/bottom border
}

export function fitNameHeights() {
  document.querySelectorAll("#items-table .name-input").forEach(fitHeight);
}

export function renderExtras() {
  const b = state.bill;
  const head = h("tr", {},
    h("th", {}, "Charge"),
    h("th", {}, "Amount"),
    h("th", {}, "Split by"),
    ...b.people.map((p) => h("th", {}, p)),
    h("th", {}, "")
  );
  const rows = b.extras.map((ex) =>
    h("tr", { "data-row": `extra:${ex.id}` },
      h("td", { class: "name" },
        h("input", { value: ex.label, oninput: (e) => { ex.label = e.target.value; saveSoon(); } }),
        h("div", { class: "count-hint" })
      ),
      h("td", { class: "price", "data-label": "Amount" },
        h("input", { type: "number", step: "0.01", inputMode: "decimal", value: ex.amount || "", placeholder: "0.00",
          oninput: (e) => { ex.amount = Number(e.target.value) || 0; saveSoon(); } })
      ),
      h("td", { class: "mode", "data-label": "Split by" },
        h("select", {
          onchange: (e) => {
            ex.mode = e.target.value;
            if (ex.mode === "proportional") {
              ex.ratio = false;
              if (ex.shares) ex.shares = Object.fromEntries(Object.entries(ex.shares).map(([p, w]) => [p, w > 0 ? 1 : 0]));
            }
            saveNow({ rerender: true });
          },
        },
          h("option", { value: "proportional", selected: ex.mode === "proportional" }, "Items' cost"),
          h("option", { value: "shares", selected: ex.mode !== "proportional" }, "Shares")
        )
      ),
      ...b.people.map((p) => shareCell(ex, p)),
      h("td", { class: "row-actions" },
        ...shareActions(ex, { allowCount: ex.mode !== "proportional" }),
        h("button", { class: "icon-btn", title: "Remove charge", onclick: () => removeExtra(ex) }, "×")
      )
    )
  );
  const foot = h("tr", { class: "total-row" },
    h("td", {}, "Charges total"),
    h("td", { class: "tot", "data-total": "extras:all", "data-label": "All" }, ""),
    h("td", {}),
    ...totalCells("extras"),
    h("td", {})
  );
  $("#extras-table").replaceChildren(h("thead", {}, head), h("tbody", {}, rows), h("tfoot", {}, foot));
}

export function renderRemoved() {
  const removed = state.bill.items.filter((i) => i.removed);
  $("#removed-card").hidden = removed.length === 0;
  $("#removed-count").textContent = removed.length;
  $("#removed-total").textContent = money(removed.reduce((s, i) => s + (Number(i.price) || 0), 0));
  $("#removed-table").replaceChildren(
    h("tbody", {},
      removed.map((item) =>
        h("tr", {},
          h("td", { class: "name" }, h("div", { class: "removed-name" }, item.name),
            h("div", { class: "note" }, [item.removed_reason, item.note].filter(Boolean).join(" · "))),
          h("td", { class: "num" }, `× ${item.qty}`),
          h("td", { class: "num" }, money(item.price)),
          h("td", { class: "row-actions" },
            h("button", { class: "btn small", onclick: () => restoreItem(item) }, "Restore"),
            h("button", { class: "icon-btn", title: "Delete permanently", onclick: () => deleteItemForever(item) }, "Delete")
          )
        )
      )
    )
  );
}

export function updateRow(obj, kind, shares, leftover) {
  const tr = document.querySelector(`tr[data-row="${kind}:${obj.id}"]`);
  if (!tr) return;
  const people = state.bill.people;
  const amount = Number(kind === "item" ? obj.price : obj.amount) || 0;
  tr.classList.toggle("unassigned", amount !== 0 && (people.every((p) => !isOn(obj, p)) || leftover > 0));
  tr.classList.toggle("over", leftover < 0);
  tr.querySelectorAll(".share").forEach((el) => {
    const p = el.dataset.person;
    const fixed = isFixed(obj, p);
    el.classList.toggle("on", isOn(obj, p));
    el.classList.toggle("fixed", fixed);
    const count = el.querySelector(".s-count");
    if (count) count.disabled = fixed;
    const input = el.querySelector(".s-amt");
    if (input !== document.activeElement) {
      input.value = fixed ? obj.fixed[p].toFixed(2) : shares[p] != null ? shares[p].toFixed(2) : "";
    }
  });
  const hint = tr.querySelector(".count-hint");
  if (hint) {
    const msgs = [];
    let warn = false;
    if (countMode(obj)) {
      const parts = people.filter((p) => !isFixed(obj, p)).map((p) => weightOf(obj, p));
      const total = parts.reduce((a, b) => a + b, 0);
      let text = `Split ${parts.map(fmtNum).join(" : ")} = ${fmtNum(total)} total`;
      const fixedCount = people.length - parts.length;
      if (kind === "item" && !fixedCount && Number(obj.qty) > 0 && total > 0 && Math.abs(total - Number(obj.qty)) > 1e-9) {
        text += ` (qty is ${fmtNum(Number(obj.qty))})`;
        warn = true;
      }
      msgs.push(text);
    }
    if (obj.fixed) {
      const pinned = Object.entries(obj.fixed).map(([p, v]) => `${p} ${money(v)}`).join(", ");
      msgs.push(`Fixed: ${pinned}`);
    }
    if (leftover > 0) { msgs.push(`${money(leftover)} not assigned to anyone`); warn = true; }
    if (leftover < 0) { msgs.push(`fixed amounts are ${money(-leftover)} more than the price`); warn = true; }
    hint.textContent = msgs.join(" · ");
    hint.classList.toggle("warn", warn);
  }
}

export function setTotal(key, value) {
  const el = document.querySelector(`[data-total="${key}"]`);
  if (el) el.textContent = money(value);
}

// Updates everything derived from the split without rebuilding inputs (keeps focus while typing).
export function renderComputed() {
  const b = state.bill;
  if (!b) return;
  const s = (state.split = splitOf(b));
  const leftovers = s.leftovers || {};

  for (const item of activeItems()) updateRow(item, "item", s.item_shares[item.id] || {}, leftovers[item.id] || 0);
  for (const ex of b.extras) updateRow(ex, "extra", (s.extra_shares || {})[ex.id] || {}, leftovers[ex.id] || 0);

  setTotal("items:all", s.items_total);
  setTotal("extras:all", s.extras_total);
  for (const pp of s.per_person) {
    setTotal(`items:${pp.name}`, pp.subtotal);
    setTotal(`extras:${pp.name}`, pp.extras);
  }

  const owesText = (pp) =>
    !b.paid_by ? "" :
    pp.name === b.paid_by ? `Gets back ${money(s.per_person.reduce((sum, o) => sum + o.owes, 0))}` :
    `Owes ${b.paid_by} ${money(pp.owes)}`;

  const cards = s.per_person.map((pp) => {
    const isPayer = pp.name === b.paid_by;
    return h("div", { class: "person-card" + (isPayer ? " payer" : "") },
      h("div", { class: "pc-name" }, pp.name, isPayer ? h("span", { class: "badge" }, "Paid") : null),
      h("div", { class: "pc-total" }, money(pp.total)),
      h("div", { class: "pc-break" }, `Items ${money(pp.subtotal)} · Tax/fees ${money(pp.extras)}`),
      b.paid_by ? h("div", { class: "pc-owes" }, owesText(pp)) : null
    );
  });

  // Compare against what Walmart actually charged (only known for v1.1+ exports).
  const wm = b.walmart || {};
  let check = null;
  if (wm.total != null) {
    const diff = Math.round((s.grand_total - wm.total) * 100) / 100;
    check = diff === 0
      ? h("div", { class: "pc-check ok" }, "✓ Matches Walmart total")
      : h("div", { class: "pc-check off" }, `Walmart charged ${money(wm.total)} (${diff > 0 ? "+" : ""}${money(diff)} off)`);
  }
  cards.push(
    h("div", { class: "person-card total-card" },
      h("div", { class: "pc-name" }, "Bill total"),
      h("div", { class: "pc-total" }, money(s.grand_total)),
      h("div", { class: "pc-break" }, `Items ${money(s.items_total)} · Tax/fees ${money(s.extras_total)}`),
      check
    )
  );
  $("#summary").replaceChildren(...cards);

  // Totals table at the end of the bill.
  const assigned = s.per_person.reduce((a, pp) => a + pp.total, 0);
  $("#totals-table").replaceChildren(
    h("thead", {}, h("tr", {}, h("th", {}, "Person"), h("th", {}, "Items"), h("th", {}, "Tax & fees"), h("th", {}, "Total"), h("th", {}, ""))),
    h("tbody", {},
      s.per_person.map((pp) =>
        h("tr", { class: pp.name === b.paid_by ? "payer" : "" },
          h("td", {}, pp.name),
          h("td", { class: "num" }, money(pp.subtotal)),
          h("td", { class: "num" }, money(pp.extras)),
          h("td", { class: "num strong" }, money(pp.total)),
          h("td", { class: pp.name === b.paid_by ? "pos" : "neg" }, owesText(pp))
        )
      )
    ),
    h("tfoot", {},
      h("tr", { class: "total-row" },
        h("td", {}, "Bill total"),
        h("td", { class: "num" }, money(s.items_total)),
        h("td", { class: "num" }, money(s.extras_total)),
        h("td", { class: "num strong" }, money(s.grand_total)),
        h("td", { class: "muted" },
          Math.abs(assigned - s.grand_total) > 0.004 ? `${money(assigned)} assigned to people` : "")
      )
    )
  );

  const warn = $("#unassigned-warning");
  const parts = [];
  if (s.unassigned) parts.push(`${money(s.unassigned)} isn't assigned to anyone`);
  if (s.over_assigned) parts.push(`fixed amounts add up to ${money(s.over_assigned)} more than the prices`);
  warn.hidden = !parts.length;
  warn.textContent = parts.length ? parts.join("; ") + " (highlighted below)." : "";
  renderApproval();
}

// --------------------------------------------------------------------------- approvals

const STATE_TEXT = {
  approved: "approved",
  waiting: "hasn't approved",
  changed: "approved an earlier version",
  unclaimed: "nobody has picked this name yet",
  "no-account": "no account, not needed",
};

/** "Sam $20.00 → $25.00", "Jo now owes $5.00", "Paid by Alex → Sam" since an approval. */
function changeList(oldSig, newSig) {
  const c = sigChanges(oldSig, newSig);
  const fmt = (cents) => money(cents / 100);
  return [
    ...(c.payer ? [`Paid by ${c.payer.before} → ${c.payer.after}`] : []),
    ...c.amounts.map((x) =>
      x.before == null ? `${x.name} now owes ${fmt(x.after)}` :
      x.after == null ? `${x.name} no longer owes anything (was ${fmt(x.before)})` :
      `${x.name} ${fmt(x.before)} → ${fmt(x.after)}`),
  ];
}

/**
 * The approval card under the bill's totals: who has approved this split, and the signed-in
 * user's button to approve it. A bill counts in Balances only once everyone on it approves.
 */
let approvalKey = "";                 // what the card shows now, to skip identical redraws
let lastShown = { bill: null, mine: null, complete: false };

export function renderApproval() {
  const el = $("#approval");
  const b = state.bill;
  if (!b || b.settled) { el.hidden = true; approvalKey = ""; return; }
  const bill = normalizeBill(clone(b));
  const split = state.split || computeSplit(bill);
  el.hidden = false;

  if (!bill.paid_by) {
    approvalKey = "";
    el.className = "card approval attention";
    el.replaceChildren(
      h("div", { class: "card-title" }, "Who paid?"),
      h("p", { class: "hint" }, "Pick who paid at the top of the bill. It can't count in Balances until it has a payer."));
    return;
  }
  const a = approvalFor(bill, split);
  if (!a.sig) { el.hidden = true; approvalKey = ""; return; } // nobody owes anybody on this bill

  const me = state.user?.uid;
  const unfinished = split.unassigned || split.over_assigned;
  // Redrawn on every keystroke otherwise: skip when nothing shown would change (keeps focus and
  // doesn't replay animations).
  const key = JSON.stringify([bill.id, a.sig, a.people, a.mine, a.myApproval?.sig, !!unfinished, myPerson()]);
  if (key === approvalKey && !el.hidden) return;
  approvalKey = key;
  // Celebrate only the moment it changes, not every time the card is drawn.
  const same = lastShown.bill === bill.id;
  const justApproved = same && lastShown.mine !== "approved" && a.mine === "approved";
  const justComplete = same && !lastShown.complete && a.complete;
  lastShown = { bill: bill.id, mine: a.mine, complete: a.complete };
  const chips = a.people.map((p) => h("span", { class: `ap-chip ${p.state}`, title: STATE_TEXT[p.state] },
    h("span", { class: "ap-icon", "aria-hidden": "true" }, p.state === "approved" ? "✓" : p.state === "no-account" ? "–" : p.state === "changed" ? "↻" : "…"),
    h("span", {}, p.name, p.uid === me ? " (you)" : ""),
    h("span", { class: "ap-state" }, STATE_TEXT[p.state])));

  let action = null;
  if (a.mine === "approve" || a.mine === "reapprove") {
    const changes = a.mine === "reapprove" ? changeList(a.myApproval.sig, a.sig) : [];
    action = h("div", { class: "ap-action" },
      changes.length ? h("div", { class: "ap-changes" }, h("b", {}, "Changed since you approved: "), changes.join(" · ")) : null,
      h("div", { class: "ap-mine" }, billLine(bill, myPerson())),
      unfinished ? h("p", { class: "hint warn-text" }, "Some money isn't assigned correctly yet (see the warning above). Fix it before approving.") : null,
      h("button", { class: "btn primary ap-approve", type: "button", disabled: !!unfinished, onclick: approve },
        a.mine === "reapprove" ? "Approve the new split" : "Approve split"));
  } else if (a.mine === "approved") {
    action = h("div", { class: "ap-action done" },
      h("span", { class: "ap-done" }, h("span", { class: "ap-tick" + (justApproved ? " just" : ""), "aria-hidden": "true" }, "✓"), " You approved this split"),
      h("button", { class: "btn small ghost", type: "button", onclick: withdraw }, "Withdraw"));
  } else if (a.mine === "pick-name") {
    action = h("div", { class: "ap-action" },
      h("p", { class: "hint" }, "Pick which name on bills is you, then you can approve."),
      h("button", { class: "btn primary", type: "button", onclick: openWhoAmI }, "Pick your name"));
  }

  el.className = "card approval" + (a.complete ? " complete" : a.mine === "approve" || a.mine === "reapprove" ? " attention" : "")
    + (justComplete ? " just-complete" : "");
  el.replaceChildren(
    h("div", { class: "card-title row" },
      h("span", {}, "Approvals"),
      h("span", { class: "pill " + (a.complete ? "ok" : "wait") }, a.complete ? "✓ Counted in Balances" : "Not in Balances yet")),
    h("div", { class: "ap-chips" }, chips),
    action,
    h("p", { class: "hint ap-foot" }, a.complete
      ? "Everyone on this bill agreed to these amounts. Changing anyone's amount or who paid asks everyone again."
      : "A bill counts in Balances once everyone on it approves. Changing anyone's amount or who paid asks everyone again."));
}

function approve() {
  flushSave(); // the copy everyone else sees is the one being approved
  const bill = normalizeBill(clone(state.bill));
  const sig = billSig(bill, computeSplit(bill));
  if (!sig) return;
  const gid = state.groupId;
  const others = approvalFor(bill).people.filter((p) => p.uid !== state.user.uid && p.state !== "approved" && p.state !== "no-account");
  db.approveBill(gid, bill.id, sig).catch(fail("Could not approve"));
  toast(others.length ? `Approved. ${waitingText({ people: others })}.` : "Approved by everyone 🎉 It now counts in Balances.");
}

function withdraw() {
  if (!confirm("Withdraw your approval? The bill stops counting in Balances until you approve again.")) return;
  db.withdrawApproval(state.groupId, state.bill.id).catch(fail("Could not withdraw approval"));
}

/** A short status for the bill list: what the bill is waiting for, or that it's approved. */
function statusPill(bill) {
  if (bill.settled) return h("span", { class: "badge" }, "Settled");
  if (!bill.paid_by) return h("span", { class: "pill wait" }, "Who paid?");
  const a = approvalFor(bill);
  if (!a.sig) return null;
  if (a.complete) return h("span", { class: "pill ok" }, "✓ Approved");
  if (a.mine === "approve") return h("span", { class: "pill you" }, "Needs your OK");
  if (a.mine === "reapprove") return h("span", { class: "pill you" }, "Changed: approve again");
  if (a.mine === "pick-name") return h("span", { class: "pill wait" }, "Pick your name");
  return h("span", { class: "pill wait" }, waitingText(a));
}
// --------------------------------------------------------------------------- bill actions

export function toggleColumn(person) {
  const items = visibleItems();
  const allOn = items.every((i) => isOn(i, person));
  for (const item of items) {
    if (allOn) { setFixed(item, person, null); setWeight(item, person, 0); }
    else if (!isOn(item, person)) setWeight(item, person, 1);
  }
  saveNow({ rerender: true });
}

export function removeItem(item) {
  item.removed = true;
  item.removed_reason = "Removed by you";
  saveNow({ rerender: true });
  toast(`Removed "${item.name}"`, { action: { label: "Undo", fn: () => restoreItem(item) } });
}

export function restoreItem(item) {
  const live = state.bill.items.find((i) => i.id === item.id);
  if (!live) return;
  live.removed = false;
  live.removed_reason = "";
  saveNow({ rerender: true });
}

export function deleteItemForever(item) {
  if (!confirm(`Permanently delete "${item.name}"? It can't be restored after this.`)) return;
  state.bill.items = state.bill.items.filter((i) => i.id !== item.id);
  saveNow({ rerender: true });
}

export function removeExtra(ex) {
  const billId = state.bill.id;
  const index = state.bill.extras.indexOf(ex);
  state.bill.extras = state.bill.extras.filter((x) => x !== ex);
  saveNow({ rerender: true });
  toast(`Removed "${ex.label}"`, {
    action: {
      label: "Undo",
      fn: () => {
        const b = state.bill; // the save response replaces state.bill, so look it up again
        if (!b || b.id !== billId || b.extras.some((x) => x.id === ex.id)) return;
        b.extras.splice(Math.min(index, b.extras.length), 0, ex);
        saveNow({ rerender: true });
      },
    },
  });
}

export function addPerson(name) {
  name = name.trim();
  const b = state.bill;
  if (!name || b.people.includes(name)) return;
  // "Equal" rows automatically include the new person; customised rows give them 0 parts.
  b.people.push(name);
  for (const obj of [...b.items, ...b.extras]) if (obj.shares != null) obj.shares[name] = 0;
  if (!b.paid_by) b.paid_by = name;
  saveNow({ rerender: true });
}

export function removePerson(name) {
  const b = state.bill;
  b.people = b.people.filter((p) => p !== name);
  for (const obj of [...b.items, ...b.extras]) {
    if (obj.shares) delete obj.shares[name];
    setFixed(obj, name, null);
  }
  if (b.paid_by === name) b.paid_by = b.people[0] || null;
  saveNow({ rerender: true });
}

// --------------------------------------------------------------------------- sidebar

export function sortedBills() {
  return [...state.bills.values()].sort((a, b) =>
    (b.date || "").localeCompare(a.date || "") || (b.created_at || "").localeCompare(a.created_at || ""));
}

export function renderSidebar() {
  const list = $("#bill-list");
  const bills = sortedBills().map((b) => normalizeBill(clone(state.bill?.id === b.id ? state.bill : b)));
  list.replaceChildren(
    ...bills.map((bill) => {
      const b = billSummary(bill);
      return h("li", { class: state.bill?.id === b.id ? "active" : "", onclick: () => { openBill(b.id); enterDetail(); } },
        h("div", { class: "bl-name", title: b.name }, b.name),
        h("div", { class: "bl-meta" },
          h("span", {}, `${b.date || ""} · ${b.item_count} items`),
          h("span", { class: "bl-amt" }, money(b.grand_total))
        ),
        h("div", { class: "bl-status" }, statusPill(bill))
      );
    })
  );
  if (!bills.length) list.append(h("li", { class: "hint" }, state.billsLoaded ? "No bills yet." : "Loading…"));
  renderBadges();
}

export function renderRoster() {
  const people = roster();
  $("#roster-chips").replaceChildren(
    ...people.map((p) =>
      h("span", { class: "chip" }, p,
        h("button", { class: "icon-btn", title: `Remove ${p} from defaults`, onclick: () => setRoster(people.filter((x) => x !== p)) }, "×"))
    )
  );
  $("#roster-list").replaceChildren(...people.map((p) => h("option", { value: p })));
}

export function setRoster(people) {
  db.updateGroup(state.groupId, { people: [...new Set(people)] }).catch(fail("Could not update people"));
}

// --------------------------------------------------------------------------- bill view

/**
 * Who may mark a bill settled (or reopen it): the person who paid, since it's their money. If
 * nobody has claimed the payer's name, anyone can.
 */
export function settleBlockedReason(b) {
  const payer = accountOf(group(), b.paid_by);
  return payer && payer !== state.user?.uid ? `Only ${b.paid_by}, who paid, can ${b.settled ? "reopen" : "mark"} this bill${b.settled ? "" : " settled"}.` : "";
}

export function renderSettled(b) {
  const btn = $("#bill-settled");
  btn.setAttribute("aria-pressed", String(!!b.settled));
  btn.textContent = b.settled ? "✓ Settled" : "Mark settled";
  const blocked = settleBlockedReason(b);
  btn.classList.toggle("locked", !!blocked);
  btn.setAttribute("aria-disabled", String(!!blocked));
  btn.title = blocked || (b.settled ? "Reopen: count this bill in Balances again" : "Settled bills are left out of Balances");
}

export function renderBill() {
  const b = state.bill;
  $("#empty-state").hidden = !!b;
  $("#bill-view").hidden = !b;
  if (!b) { showDetail(false); return; }

  if (document.activeElement !== $("#bill-name")) $("#bill-name").value = b.name;
  $("#bill-date").value = b.date || "";
  renderSettled(b);

  const wm = b.walmart || {};
  $("#bill-order").textContent = wm.order_number ? `Walmart order #${wm.order_number}` : "";

  const editor = state.meta.updatedBy?.[b.id];
  const editorName = editor && editor !== state.user?.uid ? group()?.memberNames?.[editor] : null;
  $("#bill-updated").textContent = editorName ? `Last edited by ${editorName}` : "";

  $("#bill-paid-by").replaceChildren(
    h("option", { value: "" }, "—"),
    ...b.people.map((p) => h("option", { value: p, selected: p === b.paid_by }, p))
  );

  $("#people-chips").replaceChildren(
    ...b.people.map((p) =>
      h("span", { class: "chip" }, p,
        h("button", { class: "icon-btn", title: `Remove ${p} from this bill`, onclick: () => removePerson(p) }, "×"))
    )
  );
  if (!b.people.length) $("#people-chips").append(h("span", { class: "hint" }, "Add the people splitting this bill →"));

  renderItems();
  renderExtras();
  renderRemoved();
  renderComputed();
}

/** Event listeners for the bill list and editor. */
export function wireBillView() {
  document.querySelectorAll(".js-blank").forEach((btn) => btn.addEventListener("click", async () => {
    const bill = newBill({ items: [], charges: [] }, { name: "New bill", people: roster() });
    state.bills.set(bill.id, bill);
    db.saveBill(state.groupId, bill, nextRev()).catch(fail("Could not create bill"));
    showView("bills");
    openBill(bill.id);
    enterDetail();
  }));
  $("#bill-name").addEventListener("input", (e) => { state.bill.name = e.target.value; saveSoon(); });
  $("#bill-date").addEventListener("change", (e) => { state.bill.date = e.target.value; saveNow(); });
  $("#bill-paid-by").addEventListener("change", (e) => { state.bill.paid_by = e.target.value || null; saveNow(); });
  $("#bill-settled").addEventListener("click", () => {
    const blocked = settleBlockedReason(state.bill);
    if (blocked) { toast(blocked); return; }
    state.bill.settled = !state.bill.settled;
    renderSettled(state.bill);
    saveNow();
  });
  $("#btn-export").addEventListener("click", () => {
    flushSave();
    const bill = normalizeBill(clone(state.bill)), split = splitOf(state.bill);
    loadXLSX().then(() => downloadSplitWorkbook(bill, split)).catch(fail("Export failed"));
  });
  $("#btn-delete").addEventListener("click", () => {
    const bill = normalizeBill(clone(state.bill));
    const counted = !bill.settled && approvalFor(bill).sig && approvalFor(bill).complete;
    if (!confirm(`Delete the whole bill "${bill.name}"? This can't be undone.`
      + (counted ? "\n\nEveryone approved it and it counts in Balances: deleting it removes what it says people owe." : ""))) return;
    clearTimeout(saveTimer); saveTimer = null;
    const id = state.bill.id;
    state.bill = null;
    state.bills.delete(id);
    db.deleteBill(state.groupId, id).catch(fail("Delete failed"));
    history.replaceState(null, "", location.pathname);
    renderSidebar();
    renderBill();
  });

  $("#person-form").addEventListener("submit", (e) => {
    e.preventDefault();
    addPerson($("#person-input").value);
    $("#person-input").value = "";
  });
  $("#roster-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const name = $("#roster-input").value.trim();
    if (name && !roster().includes(name)) setRoster([...roster(), name]);
    $("#roster-input").value = "";
  });

  $("#item-filter").addEventListener("input", (e) => { state.filter = e.target.value; applyFilter(); });
  $("#btn-add-item").addEventListener("click", () => {
    state.bill.items.push({ id: newId(), name: "New item", qty: 1, note: "", price: 0, shares: null, fixed: null, removed: false, removed_reason: "" });
    saveNow({ rerender: true });
  });
  $("#btn-add-extra").addEventListener("click", () => {
    state.bill.extras.push({ id: newId(), label: "Other", amount: 0, mode: "shares", shares: null, fixed: null });
    saveNow({ rerender: true });
  });

  // Apply a remote edit that arrived while typing, once focus leaves the bill's inputs.
  $("#bill-view").addEventListener("focusout", () => setTimeout(applyRemoteIfIdle, 0));
  window.addEventListener("beforeunload", flushSave);
  window.addEventListener("pagehide", flushSave);

  // Item names wrap to fit their box, so re-fit them when the table appears (it may have been
  // rendered while hidden, e.g. the bill screen on a phone) or its width changes.
  let tableWidth = -1;
  new ResizeObserver(([entry]) => {
    const w = Math.round(entry.contentRect.width);
    if (w !== tableWidth) { tableWidth = w; fitNameHeights(); }
  }).observe($("#items-table"));
}
