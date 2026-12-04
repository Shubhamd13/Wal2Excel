// Bill Split — vanilla JS frontend. Server is the source of truth for the split math.
//
// Items and extra charges share one model:
//   obj.shares = null              -> split equally between everyone on the bill
//   obj.shares = { Me: 3, Sam: 4 } -> Me pays 3/7, Sam pays 4/7 (0 = not included)
//   obj.ratio  = true              -> show count inputs instead of on/off toggles
//   obj.fixed  = { Sam: 1 }        -> Sam pays exactly $1; the rest is split by shares
//
// The page's copy of the bill (state.bill) is the source of truth while editing: every
// change is sent to the server, which only sends back the computed split.

const state = {
  people: [],        // default roster
  bills: [],         // sidebar summaries
  importDir: "",
  bill: null,        // currently open bill
  split: null,       // server-computed split for the open bill
  filter: "",
};

const $ = (sel) => document.querySelector(sel);
const money = (n) => (n < 0 ? "-" : "") + "$" + Math.abs(n || 0).toFixed(2);
const fmtNum = (n) => String(Math.round(n * 1000) / 1000);
const newId = () => Math.random().toString(16).slice(2, 10);

function h(tag, attrs = {}, ...children) {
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
function toast(msg, { error = false, action = null } = {}) {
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

async function api(method, url, body) {
  const opts = { method, headers: {} };
  if (body instanceof FormData) opts.body = body;
  else if (body !== undefined) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `${res.status} ${res.statusText}`);
  return data;
}

// --------------------------------------------------------------------------- app state

async function loadState() {
  const s = await api("GET", "/api/state");
  state.people = s.people;
  state.bills = s.bills;
  state.importDir = s.import_dir;
  $("#btn-import").title = `Scan ${s.import_dir} for Walmart-Order-*.xlsx / ExtractedData*.xlsx`;
  renderSidebar();
  renderRoster();
}

async function openBill(id) {
  await flushSave();
  const { bill, split } = await api("GET", `/api/bills/${id}`);
  state.bill = bill;
  state.split = split;
  state.filter = "";
  $("#item-filter").value = "";
  location.hash = id;
  renderSidebar();
  renderBill();
}

// --------------------------------------------------------------------------- saving

let saveTimer = null;
let saveSeq = 0;

function payload() {
  const { name, date, people, paid_by, settled, items, extras } = state.bill;
  return { name, date, people, paid_by, settled, items, extras };
}

async function saveNow({ rerender = false } = {}) {
  clearTimeout(saveTimer);
  saveTimer = null;
  if (!state.bill) return;
  if (rerender) renderBill(); // show structural changes immediately
  const bill = state.bill;
  const seq = ++saveSeq;
  try {
    const { split } = await api("PUT", `/api/bills/${bill.id}`, payload());
    // Ignore stale responses (a newer save is in flight, or another bill was opened).
    if (seq !== saveSeq || state.bill !== bill) return;
    state.split = split;
    const summary = state.bills.find((b) => b.id === bill.id);
    if (summary) {
      Object.assign(summary, {
        name: bill.name, date: bill.date, settled: bill.settled, grand_total: split.grand_total,
        item_count: bill.items.filter((i) => !i.removed).length,
      });
    }
    for (const p of bill.people) if (!state.people.includes(p)) state.people.push(p);
    renderSidebar();
    renderRoster();
    renderComputed();
  } catch (e) {
    toast("Save failed: " + e.message, { error: true });
  }
}

function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveNow(), 400);
}

async function flushSave() {
  if (saveTimer) await saveNow();
}

// --------------------------------------------------------------------------- share model

function weightOf(obj, person) {
  if (obj.shares == null) return 1;
  return Number(obj.shares[person]) || 0;
}

const isFixed = (obj, person) => obj.fixed != null && obj.fixed[person] != null;
const isOn = (obj, person) => isFixed(obj, person) || weightOf(obj, person) > 0;

function countMode(obj) {
  if (obj.mode === "proportional") return false; // proportional charges only pick who's included
  if (obj.ratio) return true;
  return obj.shares != null && Object.values(obj.shares).some((w) => w !== 0 && w !== 1);
}

function setWeight(obj, person, w) {
  const people = state.bill.people;
  if (obj.shares == null) obj.shares = Object.fromEntries(people.map((p) => [p, 1]));
  obj.shares[person] = w;
  // In simple on/off mode, "everyone on" is stored as null so newly added people are included too.
  if (!countMode(obj) && people.every((p) => weightOf(obj, p) === 1)) obj.shares = null;
}

function setFixed(obj, person, amount) {
  if (amount == null) {
    if (obj.fixed) delete obj.fixed[person];
    if (obj.fixed && !Object.keys(obj.fixed).length) obj.fixed = null;
  } else {
    obj.fixed = { ...(obj.fixed || {}), [person]: amount };
  }
}

function setEqual(obj) {
  obj.shares = null;
  obj.ratio = false;
  obj.fixed = null;
  saveNow({ rerender: true });
}

function toggleCountMode(obj) {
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

function togglePerson(obj, person) {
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
function shareCell(obj, person) {
  const counting = countMode(obj);
  return h("td", {},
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

function shareActions(obj, { allowCount = true } = {}) {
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

const totalCells = (prefix) => state.bill.people.map((p) => h("td", { class: "tot", "data-total": `${prefix}:${p}` }, ""));

// --------------------------------------------------------------------------- sidebar

function renderSidebar() {
  const list = $("#bill-list");
  list.replaceChildren(
    ...state.bills.map((b) =>
      h("li", { class: state.bill?.id === b.id ? "active" : "", onclick: () => openBill(b.id) },
        h("div", { class: "bl-name", title: b.name }, b.name),
        h("div", { class: "bl-meta" },
          h("span", {}, `${b.date || ""} · ${b.item_count} items`),
          b.settled ? h("span", { class: "badge" }, "Settled") : h("span", {}, money(b.grand_total))
        )
      )
    )
  );
  if (!state.bills.length) list.append(h("li", { class: "hint" }, "No bills yet."));
}

function renderRoster() {
  $("#roster-chips").replaceChildren(
    ...state.people.map((p) =>
      h("span", { class: "chip" }, p,
        h("button", { class: "icon-btn", title: `Remove ${p} from defaults`, onclick: () => setRoster(state.people.filter((x) => x !== p)) }, "×"))
    )
  );
  $("#roster-list").replaceChildren(...state.people.map((p) => h("option", { value: p })));
}

async function setRoster(people) {
  const res = await api("PUT", "/api/people", { people });
  state.people = res.people;
  renderRoster();
}

// --------------------------------------------------------------------------- bill view

function renderBill() {
  const b = state.bill;
  $("#empty-state").hidden = !!b;
  $("#bill-view").hidden = !b;
  if (!b) return;

  if (document.activeElement !== $("#bill-name")) $("#bill-name").value = b.name;
  $("#bill-date").value = b.date || "";
  $("#bill-settled").checked = !!b.settled;
  $("#btn-export").href = `/api/bills/${b.id}/export.xlsx`;

  const wm = b.walmart || {};
  $("#bill-order").textContent = wm.order_number ? `Walmart order #${wm.order_number}` : "";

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

const activeItems = () => state.bill.items.filter((i) => !i.removed);

function visibleItems() {
  const f = state.filter.trim().toLowerCase();
  return activeItems().filter((i) => !f || i.name.toLowerCase().includes(f));
}

function renderItems() {
  const b = state.bill;
  const head = h("tr", {},
    h("th", {}, "Item"),
    h("th", {}, "Qty"),
    h("th", {}, "Price"),
    ...b.people.map((p) =>
      h("th", {}, h("button", { class: "col-toggle", title: `Toggle ${p} on all shown items`, onclick: () => toggleColumn(p) }, p))
    ),
    h("th", {}, "Split")
  );

  const rows = activeItems().map((item) =>
    h("tr", { "data-row": `item:${item.id}` },
      h("td", { class: "name" },
        h("input", { value: item.name, title: item.name, oninput: (e) => { item.name = e.target.title = e.target.value; saveSoon(); } }),
        item.note ? h("div", { class: "note" }, item.note) : null,
        h("div", { class: "count-hint" })
      ),
      h("td", { class: "qty" },
        h("input", { type: "number", min: "0", step: "any", value: item.qty, oninput: (e) => { item.qty = Number(e.target.value); renderComputed(); saveSoon(); } })
      ),
      h("td", { class: "price" },
        h("input", { type: "number", step: "0.01", value: item.price, oninput: (e) => { item.price = Number(e.target.value) || 0; saveSoon(); } })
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
    h("td", { class: "tot", "data-total": "items:all" }, ""),
    ...totalCells("items"),
    h("td", {})
  );
  $("#items-table").replaceChildren(h("thead", {}, head), h("tbody", {}, rows), h("tfoot", {}, foot));
  applyFilter();
}

function applyFilter() {
  const visible = new Set(visibleItems().map((i) => `item:${i.id}`));
  document.querySelectorAll("#items-table tbody tr").forEach((tr) => {
    tr.classList.toggle("hidden", !visible.has(tr.dataset.row));
  });
}

function renderExtras() {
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
      h("td", { class: "price" },
        h("input", { type: "number", step: "0.01", value: ex.amount || "", placeholder: "0.00",
          oninput: (e) => { ex.amount = Number(e.target.value) || 0; saveSoon(); } })
      ),
      h("td", {},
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
    h("td", { class: "tot", "data-total": "extras:all" }, ""),
    h("td", {}),
    ...totalCells("extras"),
    h("td", {})
  );
  $("#extras-table").replaceChildren(h("thead", {}, head), h("tbody", {}, rows), h("tfoot", {}, foot));
}

function renderRemoved() {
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

function updateRow(obj, kind, shares, leftover) {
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

function setTotal(key, value) {
  const el = document.querySelector(`[data-total="${key}"]`);
  if (el) el.textContent = money(value);
}

// Updates everything derived from the split without rebuilding inputs (keeps focus while typing).
function renderComputed() {
  const b = state.bill, s = state.split;
  if (!b || !s) return;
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
}

// --------------------------------------------------------------------------- bill actions

function toggleColumn(person) {
  const items = visibleItems();
  const allOn = items.every((i) => isOn(i, person));
  for (const item of items) {
    if (allOn) { setFixed(item, person, null); setWeight(item, person, 0); }
    else if (!isOn(item, person)) setWeight(item, person, 1);
  }
  saveNow({ rerender: true });
}

function removeItem(item) {
  item.removed = true;
  item.removed_reason = "Removed by you";
  saveNow({ rerender: true });
  toast(`Removed "${item.name}"`, { action: { label: "Undo", fn: () => restoreItem(item) } });
}

function restoreItem(item) {
  const live = state.bill.items.find((i) => i.id === item.id);
  if (!live) return;
  live.removed = false;
  live.removed_reason = "";
  saveNow({ rerender: true });
}

function deleteItemForever(item) {
  if (!confirm(`Permanently delete "${item.name}"? It can't be restored after this.`)) return;
  state.bill.items = state.bill.items.filter((i) => i.id !== item.id);
  saveNow({ rerender: true });
}

function removeExtra(ex) {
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

function addPerson(name) {
  name = name.trim();
  const b = state.bill;
  if (!name || b.people.includes(name)) return;
  // "Equal" rows automatically include the new person; customised rows give them 0 parts.
  b.people.push(name);
  for (const obj of [...b.items, ...b.extras]) if (obj.shares != null) obj.shares[name] = 0;
  if (!b.paid_by) b.paid_by = name;
  saveNow({ rerender: true });
}

function removePerson(name) {
  const b = state.bill;
  b.people = b.people.filter((p) => p !== name);
  for (const obj of [...b.items, ...b.extras]) {
    if (obj.shares) delete obj.shares[name];
    setFixed(obj, name, null);
  }
  if (b.paid_by === name) b.paid_by = b.people[0] || null;
  saveNow({ rerender: true });
}

// --------------------------------------------------------------------------- import

async function uploadFiles(files) {
  let lastId = null;
  for (const file of files) {
    if (!file.name.toLowerCase().endsWith(".xlsx")) {
      toast(`${file.name} is not an .xlsx file`, { error: true });
      continue;
    }
    const fd = new FormData();
    fd.append("file", file);
    try {
      const res = await api("POST", "/api/bills", fd);
      lastId = res.bill.id;
      const n = res.bill.items.filter((i) => !i.removed).length;
      toast(res.created ? `Imported ${n} items from ${file.name}` : `${file.name} was already imported`);
    } catch (e) {
      toast(e.message, { error: true });
    }
  }
  await loadState();
  if (lastId) openBill(lastId);
}

async function importDownloads() {
  try {
    const res = await api("POST", "/api/import-downloads");
    await loadState();
    let msg = `Scanned ${res.scanned} file(s) in ${state.importDir}: ${res.imported.length} new, ${res.skipped} already imported.`;
    if (res.errors.length) msg += " Errors: " + res.errors.join("; ");
    toast(msg, { error: res.errors.length > 0 });
    if (res.imported.length) openBill(res.imported[res.imported.length - 1]);
  } catch (e) {
    toast(e.message, { error: true });
  }
}

// --------------------------------------------------------------------------- balances

async function renderBalances() {
  const { net, transfers } = await api("GET", "/api/balances");
  const el = $("#balances");
  if (!net.length) {
    el.replaceChildren(h("div", { class: "empty" }, h("h2", {}, "All square 🎉"), h("p", {}, "No outstanding balances.")));
    return;
  }
  el.replaceChildren(
    h("div", { class: "card" },
      h("div", { class: "card-title" }, "Settle up"),
      h("div", { class: "bal-list" },
        transfers.map((t) => h("div", { class: "bal-row transfer" },
          h("span", {}, h("b", {}, t.from), " pays ", h("b", {}, t.to)),
          h("span", { class: "neg" }, money(t.amount))))
      )
    ),
    h("div", { class: "card" },
      h("div", { class: "card-title" }, "Net balance"),
      h("div", { class: "bal-list" },
        net.map((n) => h("div", { class: "bal-row" },
          h("span", {}, n.name),
          h("span", { class: n.amount >= 0 ? "pos" : "neg" }, n.amount >= 0 ? `is owed ${money(n.amount)}` : `owes ${money(-n.amount)}`)))
      )
    )
  );
}

function showView(view) {
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.view === view));
  $("#view-bills").hidden = view !== "bills";
  $("#view-balances").hidden = view !== "balances";
  if (view === "balances") flushSave().then(renderBalances);
}

// --------------------------------------------------------------------------- wiring

function wire() {
  document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => showView(t.dataset.view)));

  $("#file-input").addEventListener("change", (e) => { uploadFiles([...e.target.files]); e.target.value = ""; });
  $("#btn-import").addEventListener("click", importDownloads);
  $("#btn-blank").addEventListener("click", async () => {
    const { bill } = await api("POST", "/api/bills/blank");
    await loadState();
    showView("bills");
    openBill(bill.id);
  });

  $("#bill-name").addEventListener("input", (e) => { state.bill.name = e.target.value; saveSoon(); });
  $("#bill-date").addEventListener("change", (e) => { state.bill.date = e.target.value; saveNow(); });
  $("#bill-paid-by").addEventListener("change", (e) => { state.bill.paid_by = e.target.value || null; saveNow(); });
  $("#bill-settled").addEventListener("change", (e) => { state.bill.settled = e.target.checked; saveNow(); });
  $("#btn-export").addEventListener("click", async (e) => {
    if (saveTimer) { e.preventDefault(); await flushSave(); location.href = e.currentTarget.href; }
  });
  $("#btn-delete").addEventListener("click", async () => {
    if (!confirm(`Delete the whole bill "${state.bill.name}"? This can't be undone.`)) return;
    clearTimeout(saveTimer); saveTimer = null;
    await api("DELETE", `/api/bills/${state.bill.id}`);
    state.bill = null;
    history.replaceState(null, "", location.pathname);
    await loadState();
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
    if (name && !state.people.includes(name)) setRoster([...state.people, name]);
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

  // drag & drop anywhere
  let dragDepth = 0;
  const overlay = $("#drop-overlay");
  window.addEventListener("dragenter", (e) => { if (e.dataTransfer?.types.includes("Files")) { dragDepth++; overlay.hidden = false; } });
  window.addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; overlay.hidden = true; } });
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    dragDepth = 0;
    overlay.hidden = true;
    if (e.dataTransfer?.files.length) { showView("bills"); uploadFiles([...e.dataTransfer.files]); }
  });

  window.addEventListener("beforeunload", () => { if (saveTimer) saveNow(); });
}

(async function init() {
  wire();
  await loadState();
  const id = location.hash.slice(1);
  if (id && state.bills.some((b) => b.id === id)) openBill(id);
  else if (state.bills.length) openBill(state.bills[0].id);
  else renderBill();
})();
