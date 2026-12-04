// CartSplit split math. Pure functions, no DOM or Firebase, so it runs in the browser and in Node tests.
// Ported from billsplit/app.py. All money math is done in integer cents, and leftover pennies
// go to the largest remainders so the parts always add up exactly.
//
// Items and extra charges share one model:
//   obj.shares = null              -> split equally between everyone on the bill
//   obj.shares = { Me: 3, Sam: 4 } -> Me pays 3/7, Sam pays 4/7 (0 = not included)
//   obj.fixed  = { Sam: 1 }        -> Sam pays exactly $1; the rest is split by shares
//
// Internally, weights are arrays of [person, weight] so iteration order never depends on how
// JS orders object keys (integer-like keys such as "2" would otherwise jump to the front).

export const newId = (len = 8) => {
  const bytes = crypto.getRandomValues(new Uint8Array(Math.ceil(len / 2)));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("").slice(0, len);
};

/** Positive finite number, else 0 (drops NaN, negatives, junk). */
export function num(x) {
  if (x === null || x === undefined || x === "" || typeof x === "boolean") return x === true ? 1 : 0;
  const v = Number(x);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

export const toCents = (x) => {
  const v = Number(x || 0);
  return Number.isFinite(v) ? Math.round(v * 100) + 0 : 0; // + 0 turns -0 into 0
};

// --------------------------------------------------------------------------- normalize

function cleanShares(shares, people) {
  if (shares === null || shares === undefined) return null;
  if (Array.isArray(shares)) return Object.fromEntries(shares.filter((p) => people.includes(p)).map((p) => [p, 1]));
  const out = {};
  for (const [p, w] of Object.entries(shares)) if (people.includes(p)) out[p] = num(w);
  return out;
}

function cleanFixed(fixed, people) {
  const out = {};
  for (const [p, v] of Object.entries(fixed || {})) {
    if (v === null || v === undefined || v === "" || typeof v === "boolean") continue;
    const n = Number(v);
    if (people.includes(p) && Number.isFinite(n)) out[p] = Math.round(n * 100) / 100;
  }
  return Object.keys(out).length ? out : null;
}

/** Bring a bill (saved by an older version, imported from store.json, or edited in the UI) to the current shape. */
export function normalizeBill(bill) {
  const people = [...new Set((bill.people || []).filter(Boolean).map(String))];
  bill.people = people;
  bill.items = bill.items || [];
  for (const item of bill.items) {
    if (!item.id) item.id = newId();
    if ("assigned" in item) { item.shares = item.assigned; delete item.assigned; } // pre-shares format
    item.shares = cleanShares(item.shares, people);
    item.fixed = cleanFixed(item.fixed, people);
    item.removed = !!item.removed;
    item.removed_reason = item.removed_reason || "";
    item.note = item.note || "";
  }
  bill.extras = bill.extras || [];
  for (const ex of bill.extras) {
    if (!ex.id) ex.id = newId();
    if (ex.mode !== "proportional" && ex.mode !== "shares") ex.mode = "shares"; // old "equal"
    ex.shares = cleanShares(ex.shares, people);
    ex.fixed = cleanFixed(ex.fixed, people);
  }
  if (bill.paid_by && !people.includes(bill.paid_by)) bill.paid_by = people[0] || null;
  bill.walmart = bill.walmart || {};
  return bill;
}

// --------------------------------------------------------------------------- split math

/** Split totalCents across [key, weight] pairs. Returns Map key -> cents. */
export function distribute(totalCents, weights) {
  const ws = weights.filter(([, w]) => w > 0);
  const parts = new Map();
  if (!ws.length || totalCents === 0) return parts;
  const wsum = ws.reduce((s, [, w]) => s + w, 0);
  const raw = ws.map(([k, w]) => [k, (totalCents * w) / wsum]);
  for (const [k, v] of raw) parts.set(k, (totalCents >= 0 ? Math.floor(v) : Math.ceil(v)) + 0); // + 0 turns -0 into 0
  let leftover = totalCents - [...parts.values()].reduce((a, b) => a + b, 0);
  const step = leftover > 0 ? 1 : -1;
  // Stable sort: ties keep the original (people) order.
  const order = raw
    .map(([k, v]) => [k, Math.abs(v - parts.get(k))])
    .sort((a, b) => b[1] - a[1]);
  for (const [k] of order.slice(0, Math.abs(leftover))) parts.set(k, parts.get(k) + step);
  return parts;
}

/** [person, weight] pairs, in people order. */
export function shareWeights(shares, people) {
  if (shares === null || shares === undefined) return people.map((p) => [p, 1]);
  return people.filter((p) => p in shares && num(shares[p]) > 0).map((p) => [p, num(shares[p])]);
}

/**
 * Split one item/charge. `fixed` pins exact dollar amounts for some people; the remainder is
 * split between everyone else by `weights`. Returns { parts: Map person -> cents, left }:
 * left > 0 means money nobody is paying for, < 0 means fixed amounts exceed the price.
 */
export function splitRow(cents, weights, fixed, people) {
  const parts = new Map();
  let fixedSum = 0;
  for (const p of people) {
    if (fixed && fixed[p] !== undefined && fixed[p] !== null) {
      const c = toCents(fixed[p]);
      parts.set(p, c);
      fixedSum += c;
    }
  }
  let rest = cents - fixedSum;
  const flexible = weights.filter(([p]) => !parts.has(p));
  // Only spread the remainder if it has the same sign as the row (no negative shares for a
  // positive price because someone was pinned too high).
  if (rest && flexible.length && (rest > 0) === (cents >= 0)) {
    const dist = distribute(rest, flexible);
    if (dist.size) {
      for (const [p, c] of dist) parts.set(p, (parts.get(p) || 0) + c);
      rest = 0;
    }
  }
  return { parts, left: rest };
}

// Cents -> dollars; "+ 0" turns -0 into 0 so it never shows as "-$0.00".
const d = (c) => c / 100 + 0;
const toDollars = (parts) => Object.fromEntries([...parts].map(([p, c]) => [p, d(c)]));

export function computeSplit(bill) {
  const people = bill.people || [];
  const sub = new Map(people.map((p) => [p, 0]));
  const extras = new Map(people.map((p) => [p, 0]));
  const itemShares = {}, extraShares = {}, leftovers = {};
  const active = (bill.items || []).filter((i) => !i.removed);

  for (const item of active) {
    const { parts, left } = splitRow(toCents(item.price), shareWeights(item.shares, people), item.fixed, people);
    if (left) leftovers[item.id] = left;
    itemShares[item.id] = toDollars(parts);
    for (const [p, c] of parts) sub.set(p, sub.get(p) + c);
  }

  for (const ex of bill.extras || []) {
    let weights = shareWeights(ex.shares, people);
    if (ex.mode === "proportional") {
      const byCost = weights.filter(([p]) => sub.get(p) > 0).map(([p]) => [p, sub.get(p)]);
      if (byCost.length) weights = byCost;
    }
    const { parts, left } = splitRow(toCents(ex.amount), weights, ex.fixed, people);
    if (left) leftovers[ex.id] = left;
    extraShares[ex.id] = toDollars(parts);
    for (const [p, c] of parts) extras.set(p, extras.get(p) + c);
  }

  const itemsTotal = active.reduce((s, i) => s + toCents(i.price), 0);
  const extrasTotal = (bill.extras || []).reduce((s, e) => s + toCents(e.amount), 0);
  const leftVals = Object.values(leftovers);

  return {
    items_total: d(itemsTotal),
    extras_total: d(extrasTotal),
    grand_total: d(itemsTotal + extrasTotal),
    unassigned: d(leftVals.filter((c) => c > 0).reduce((a, b) => a + b, 0)),
    over_assigned: d(-leftVals.filter((c) => c < 0).reduce((a, b) => a + b, 0)),
    leftovers: Object.fromEntries(Object.entries(leftovers).map(([k, c]) => [k, d(c)])),
    per_person: people.map((p) => {
      const total = sub.get(p) + extras.get(p);
      return {
        name: p,
        subtotal: d(sub.get(p)),
        extras: d(extras.get(p)),
        total: d(total),
        owes: p === bill.paid_by ? 0 : d(total),
      };
    }),
    item_shares: itemShares,
    extra_shares: extraShares,
  };
}

/**
 * Net balance per person across all unsettled bills (+ = is owed money), plus settle-up transfers.
 * Unsettled payments ({from, to, amount}) count as money already paid back: `from` owes that much
 * less and `to` is owed that much less.
 */
export function computeBalances(bills, payments = []) {
  const net = new Map();
  const add = (p, c) => net.set(p, (net.get(p) || 0) + c);
  for (const bill of bills) {
    if (bill.settled || !bill.paid_by) continue;
    const split = computeSplit(bill);
    for (const row of split.per_person) {
      if (row.name === bill.paid_by) continue;
      const cents = toCents(row.total);
      add(row.name, -cents);
      add(bill.paid_by, cents);
    }
  }
  for (const p of payments) {
    if (p.settled || !p.from || !p.to || p.from === p.to) continue;
    const cents = toCents(Number(p.amount) || 0);
    add(p.from, cents);
    add(p.to, -cents);
  }

  // Greedy settle-up: match biggest debtor with biggest creditor.
  const debtors = [...net].filter(([, c]) => c < 0).map(([p, c]) => [p, -c]).sort((a, b) => b[1] - a[1]);
  const creditors = [...net].filter(([, c]) => c > 0).sort((a, b) => b[1] - a[1]);
  const transfers = [];
  let i = 0, j = 0;
  while (i < debtors.length && j < creditors.length) {
    const amt = Math.min(debtors[i][1], creditors[j][1]);
    transfers.push({ from: debtors[i][0], to: creditors[j][0], amount: d(amt) });
    debtors[i][1] -= amt;
    creditors[j][1] -= amt;
    if (debtors[i][1] === 0) i++;
    if (creditors[j][1] === 0) j++;
  }

  return {
    net: [...net].sort((a, b) => b[1] - a[1]).map(([name, c]) => ({ name, amount: d(c) })),
    transfers,
  };
}

export function billSummary(bill) {
  return {
    id: bill.id,
    name: bill.name,
    date: bill.date,
    settled: !!bill.settled,
    paid_by: bill.paid_by,
    item_count: (bill.items || []).filter((i) => !i.removed).length,
    grand_total: computeSplit(bill).grand_total,
  };
}
