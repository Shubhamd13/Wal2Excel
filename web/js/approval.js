// Approvals: a bill only counts in Balances once everyone it charges has approved its split, and a
// payment only counts once the person it was paid to confirms it. Pure functions, no DOM or
// Firebase, so they run in the browser and in Node tests.
//
// People on bills are plain names. A name belongs to an account once that household member picks
// it as theirs (group.personOf: {uid: name}). For each name a bill involves:
//   - claimed by a member           -> that member must approve
//   - unclaimed, and some member hasn't picked a name yet -> wait: it might be theirs
//   - unclaimed, every member has a name -> nobody has an account for it, so no approval needed
//
// An approval is tied to the bill's "signature": who paid and what everyone else owes them. Edits
// that move no money (renaming an item, fixing a typo) keep approvals; any change to someone's
// amount or to who paid asks again.

import { computeSplit, toCents } from "./split.js";

/** uid of the current member who picked `name` as theirs, or null. */
export function accountOf(group, name) {
  for (const [uid, n] of Object.entries(group?.personOf || {})) {
    if (n === name && (group.members || []).includes(uid)) return uid;
  }
  return null;
}

/** Members who haven't picked their name on bills yet. */
export const unnamedMembers = (group) => (group?.members || []).filter((uid) => !group.personOf?.[uid]);

/**
 * The money a bill moves, as a string: [payer, [[name, cents owed], ...]] sorted by name.
 * Empty when nobody owes anybody (no payer, or the payer's the only one charged).
 */
export function billSig(bill, split = computeSplit(bill)) {
  if (!bill.paid_by) return "";
  const owed = split.per_person
    .filter((p) => p.name !== bill.paid_by && toCents(p.total) !== 0)
    .map((p) => [p.name, toCents(p.total)])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return owed.length ? JSON.stringify([bill.paid_by, owed]) : "";
}

const parseSig = (sig) => {
  try {
    const [payer, owed] = JSON.parse(sig);
    return { payer, owed: new Map(owed) };
  } catch {
    return null;
  }
};

/**
 * What changed between the split someone approved and the split now, for "changed since you
 * approved". Returns [{name, before, after}] in cents (null = not on the bill), plus a payer change.
 */
export function sigChanges(oldSig, newSig) {
  const a = parseSig(oldSig), b = parseSig(newSig);
  if (!a || !b) return { payer: null, amounts: [] };
  const names = [...new Set([...a.owed.keys(), ...b.owed.keys()])];
  return {
    payer: a.payer !== b.payer ? { before: a.payer, after: b.payer } : null,
    amounts: names
      .map((name) => ({ name, before: a.owed.get(name) ?? null, after: b.owed.get(name) ?? null }))
      .filter((c) => c.before !== c.after),
  };
}

/**
 * Where a bill stands.
 *   bill       a normalized bill
 *   approvals  {uid: {sig}} as stored on the bill
 *   group      the household ({members, personOf})
 *   me         the signed-in user's uid
 * Returns {
 *   sig,                   "" when the bill moves no money
 *   people: [{name, uid, state}]  state: "approved" | "waiting" | "changed" | "unclaimed" | "no-account"
 *   complete,              true when it can count in Balances
 *   mine,                  "approve" | "reapprove" | "approved" | "pick-name" | null (not involved)
 *   myApproval,            the signed-in user's stored approval, if any
 * }
 */
export function approvalOf(bill, approvals, group, me, split) {
  const sig = billSig(bill, split || computeSplit(bill));
  const myName = group?.personOf?.[me] || null;
  if (!sig) return { sig, people: [], complete: true, mine: null, myApproval: approvals?.[me] || null };

  const [payer, owed] = JSON.parse(sig);
  const involved = [payer, ...owed.map(([n]) => n)];
  const waitingForNames = unnamedMembers(group).length > 0;
  const people = involved.map((name) => {
    const uid = accountOf(group, name);
    if (!uid) return { name, uid: null, state: waitingForNames ? "unclaimed" : "no-account" };
    const a = approvals?.[uid];
    return { name, uid, state: !a ? "waiting" : a.sig === sig ? "approved" : "changed" };
  });

  const complete = people.every((p) => p.state === "approved" || p.state === "no-account");
  const minePerson = people.find((p) => p.uid === me);
  const mine = minePerson
    ? (minePerson.state === "approved" ? "approved" : minePerson.state === "changed" ? "reapprove" : "approve")
    : !myName && people.some((p) => p.state === "unclaimed") ? "pick-name" : null;
  return { sig, people, complete, mine, myApproval: approvals?.[me] || null };
}

/**
 * A payment counts once the person it was paid to confirms it. Recording it yourself as the
 * recipient counts as confirming. Returns "confirmed" | "waiting" | "unclaimed" and, when
 * waiting, the uid who has to confirm.
 */
export function paymentStatus(p, group) {
  const uid = accountOf(group, p.to);
  if (uid) return p.confirmed_by === uid || p.created_by === uid ? { state: "confirmed" } : { state: "waiting", uid };
  return unnamedMembers(group).length ? { state: "unclaimed" } : { state: "confirmed" };
}
