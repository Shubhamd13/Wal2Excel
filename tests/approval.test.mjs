// Bill approvals and payment confirmations (web/js/approval.js).
import { test } from "node:test";
import assert from "node:assert/strict";

const { normalizeBill } = await import("../web/js/split.js");
const { approvalOf, billSig, paymentStatus, sigChanges } = await import("../web/js/approval.js");

// Alex paid $40 for one item split equally with Sam: Sam owes Alex $20.
const bill = (extra = {}) => normalizeBill({
  id: "b1", name: "Groceries", people: ["Alex", "Sam"], paid_by: "Alex", settled: false,
  items: [{ id: "i1", name: "Food", price: 40, qty: 1, shares: null }], extras: [], ...extra,
});
const house = (personOf = { alex: "Alex", sam: "Sam" }, members = ["alex", "sam"]) => ({ members, personOf });
const states = (a) => Object.fromEntries(a.people.map((p) => [p.name, p.state]));

test("a new bill waits for both people", () => {
  const a = approvalOf(bill(), {}, house(), "alex");
  assert.deepEqual(states(a), { Alex: "waiting", Sam: "waiting" });
  assert.equal(a.complete, false);
  assert.equal(a.mine, "approve");
});

test("it counts once both approve the same split", () => {
  const sig = billSig(bill());
  const one = approvalOf(bill(), { alex: { sig } }, house(), "alex");
  assert.equal(one.complete, false);
  assert.equal(one.mine, "approved");
  const both = approvalOf(bill(), { alex: { sig }, sam: { sig } }, house(), "sam");
  assert.equal(both.complete, true);
  assert.equal(both.mine, "approved");
});

test("changing someone's amount asks again; renaming an item doesn't", () => {
  const sig = billSig(bill());
  const approvals = { alex: { sig }, sam: { sig } };
  const renamed = bill({ items: [{ id: "i1", name: "Food (renamed)", price: 40, qty: 1, shares: null }] });
  assert.equal(approvalOf(renamed, approvals, house(), "sam").complete, true);

  const pricier = bill({ items: [{ id: "i1", name: "Food", price: 50, qty: 1, shares: null }] });
  const a = approvalOf(pricier, approvals, house(), "sam");
  assert.equal(a.complete, false);
  assert.deepEqual(states(a), { Alex: "changed", Sam: "changed" });
  assert.equal(a.mine, "reapprove");
  assert.deepEqual(sigChanges(sig, a.sig).amounts, [{ name: "Sam", before: 2000, after: 2500 }]);
});

test("changing who paid asks again", () => {
  const sig = billSig(bill());
  const a = approvalOf(bill({ paid_by: "Sam" }), { alex: { sig }, sam: { sig } }, house(), "alex");
  assert.equal(a.complete, false);
  assert.deepEqual(sigChanges(sig, a.sig).payer, { before: "Alex", after: "Sam" });
});

test("a name nobody can claim needs no approval; one that might be a member's waits", () => {
  const b = bill({ people: ["Alex", "Sam", "Jo"] });
  const sig = billSig(b);
  // Everyone has picked a name, and nobody is Jo: Jo has no account.
  const all = approvalOf(b, { alex: { sig }, sam: { sig } }, house(), "alex");
  assert.equal(states(all).Jo, "no-account");
  assert.equal(all.complete, true);
  // A third member hasn't picked a name yet: Jo might be them.
  const g = house({ alex: "Alex", sam: "Sam" }, ["alex", "sam", "newbie"]);
  const wait = approvalOf(b, { alex: { sig }, sam: { sig } }, g, "newbie");
  assert.equal(states(wait).Jo, "unclaimed");
  assert.equal(wait.complete, false);
  assert.equal(wait.mine, "pick-name");
});

test("a member who left no longer needs to approve", () => {
  const sig = billSig(bill());
  // Sam left: their name stays on the bill but no member has it.
  const g = house({ alex: "Alex" }, ["alex"]);
  assert.equal(approvalOf(bill(), { alex: { sig } }, g, "alex").complete, true);
});

test("a bill that moves no money needs no approval", () => {
  assert.equal(approvalOf(bill({ paid_by: null }), {}, house(), "alex").complete, true);
  const solo = bill({ items: [{ id: "i1", name: "Mine", price: 9, qty: 1, shares: { Alex: 1, Sam: 0 } }] });
  const a = approvalOf(solo, {}, house(), "alex");
  assert.equal(a.sig, "");
  assert.equal(a.complete, true);
});

test("approvals from someone not on the bill don't count", () => {
  const sig = billSig(bill());
  const g = house({ alex: "Alex", sam: "Sam", kim: "Kim" }, ["alex", "sam", "kim"]);
  assert.equal(approvalOf(bill(), { alex: { sig }, kim: { sig } }, g, "kim").complete, false);
  assert.equal(approvalOf(bill(), { alex: { sig }, kim: { sig } }, g, "kim").mine, null);
});

test("the signature doesn't depend on the order of people", () => {
  // $60 splits evenly three ways ($40 would leave a penny that goes to whoever is listed first).
  const items = [{ id: "i1", name: "Food", price: 60, qty: 1, shares: null }];
  const a = bill({ people: ["Alex", "Sam", "Jo"], items });
  const b = bill({ people: ["Jo", "Sam", "Alex"], items: structuredClone(items) });
  assert.equal(billSig(a), billSig(b));
});

test("a payment counts once the person paid confirms it", () => {
  const p = { from: "Sam", to: "Alex", amount: 20, created_by: "sam" };
  assert.deepEqual(paymentStatus(p, house()), { state: "waiting", uid: "alex" });
  assert.deepEqual(paymentStatus({ ...p, confirmed_by: "alex" }, house()), { state: "confirmed" });
  assert.deepEqual(paymentStatus({ ...p, confirmed_by: "sam" }, house()), { state: "waiting", uid: "alex" });
  // Recorded by the person who was paid: already confirmed.
  assert.deepEqual(paymentStatus({ ...p, created_by: "alex" }, house()), { state: "confirmed" });
  // Paid to a name with no account: nobody can confirm, so it counts.
  assert.deepEqual(paymentStatus({ ...p, to: "Jo" }, house()), { state: "confirmed" });
  assert.deepEqual(paymentStatus({ ...p, to: "Jo" }, house({ sam: "Sam" })), { state: "unclaimed" });
});
