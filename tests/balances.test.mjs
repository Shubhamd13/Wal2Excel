// Payments recorded in Balances (web only; the old Flask app has no payments).
import { test } from "node:test";
import assert from "node:assert/strict";

const { computeBalances, normalizeBill } = await import("../web/js/split.js");

// Panda paid $40 for one item split equally with Peach: Peach owes Panda $20.
const bill = () => normalizeBill({
  id: "b1", name: "Groceries", people: ["Panda", "Peach"], paid_by: "Panda", settled: false,
  items: [{ id: "i1", name: "Food", price: 40, qty: 1, shares: null }], extras: [],
});
const owed = (r) => Object.fromEntries(r.net.map((n) => [n.name, n.amount]));

test("no payments: Peach owes Panda 20", () => {
  const r = computeBalances([bill()]);
  assert.deepEqual(owed(r), { Panda: 20, Peach: -20 });
  assert.deepEqual(r.transfers, [{ from: "Peach", to: "Panda", amount: 20 }]);
});

test("a partial payment leaves the rest owed", () => {
  const r = computeBalances([bill()], [{ from: "Peach", to: "Panda", amount: 10 }]);
  assert.deepEqual(owed(r), { Panda: 10, Peach: -10 });
  assert.deepEqual(r.transfers, [{ from: "Peach", to: "Panda", amount: 10 }]);
});

test("payments in full make everyone square", () => {
  const r = computeBalances([bill()], [
    { from: "Peach", to: "Panda", amount: 10 },
    { from: "Peach", to: "Panda", amount: 10.0 },
  ]);
  assert.ok(r.net.every((n) => n.amount === 0));
  assert.deepEqual(r.transfers, []);
});

test("overpaying flips who owes", () => {
  const r = computeBalances([bill()], [{ from: "Peach", to: "Panda", amount: 25 }]);
  assert.deepEqual(r.transfers, [{ from: "Panda", to: "Peach", amount: 5 }]);
});

test("settled payments and settled bills are ignored", () => {
  const settledBill = { ...bill(), settled: true };
  assert.deepEqual(computeBalances([settledBill], [{ from: "Peach", to: "Panda", amount: 20, settled: true }]).transfers, []);
  assert.deepEqual(
    computeBalances([bill()], [{ from: "Peach", to: "Panda", amount: 20, settled: true }]).transfers,
    [{ from: "Peach", to: "Panda", amount: 20 }]);
});

test("cents don't drift", () => {
  const r = computeBalances([bill()], [0.1, 0.2, 9.7].map((amount) => ({ from: "Peach", to: "Panda", amount })));
  assert.deepEqual(r.transfers, [{ from: "Peach", to: "Panda", amount: 10 }]);
});
