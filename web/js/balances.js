// Balances: who owes whom, recorded payments, approvals, and which bill name is the signed-in user.
//
// Only agreed money counts: a bill once everyone it charges has approved its split, and a payment
// once the person it was paid to has confirmed it (see approval.js).

import * as db from "./db.js";
import { computeBalances, computeSplit, normalizeBill } from "./split.js";
import { approvalOf, paymentStatus } from "./approval.js";
import { $, clone, fail, group, h, money, nextRev, pref, roster, state, toast } from "./core.js";
import { flushSave, openBill, renderSettled } from "./bill-view.js";
import { enterDetail, showView } from "./layout.js";

// --------------------------------------------------------------------------- balances

/** The people name the signed-in user picked as themselves in this household, if any. */
export const myPerson = () => group()?.personOf?.[state.user?.uid] || null;
export const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** Every bill with the open bill's unsaved edits applied. */
export const currentBills = () =>
  [...state.bills.values()].map((b) => normalizeBill(clone(state.bill?.id === b.id ? state.bill : b)));

/** Where a (normalized) bill stands on approvals, for the signed-in user. */
export const approvalFor = (bill, split) =>
  approvalOf(bill, state.meta.approvals?.[bill.id] || {}, group(), state.user?.uid, split);

/** Open bills (unsettled, with a payer) that some people on them haven't approved yet. */
export const pendingBills = (bills = currentBills()) =>
  bills.filter((b) => !b.settled && b.paid_by && !approvalFor(b).complete);
/** Bills that count in Balances: everyone on them approved this split. */
export const countedBills = (bills = currentBills()) => bills.filter((b) => approvalFor(b).complete);

export const paymentState = (p) => paymentStatus(p, group());
export const countedPayments = () => state.payments.filter((p) => paymentState(p).state === "confirmed");
/** Open payments the signed-in user has to confirm (they were paid). */
export const paymentsToConfirm = () =>
  state.payments.filter((p) => !p.settled && paymentState(p).uid === state.user?.uid);

/** Names that can owe or be owed: the household's people, everyone on a bill, and anyone in a payment. */
export function knownPeople() {
  const names = new Set(roster());
  for (const b of state.bills.values()) for (const p of b.people || []) names.add(p);
  for (const p of state.payments) { names.add(p.from); names.add(p.to); }
  const me = myPerson();
  if (me) names.add(me);
  names.delete("");
  return [...names];
}

/** name -> display name of the other member who picked it as theirs. */
export function takenByOthers() {
  const g = group(), taken = new Map();
  for (const [uid, name] of Object.entries(g?.personOf || {})) {
    if (uid !== state.user?.uid && (g.members || []).includes(uid)) taken.set(name, g.memberNames?.[uid] || "another member");
  }
  return taken;
}
/** Names the signed-in user can pick as theirs (not already someone else's). */
export const availablePeople = () => {
  const taken = takenByOthers();
  return knownPeople().filter((p) => !taken.has(p));
};

/** Saves "this name is me", explaining a refusal (someone picked the name a moment earlier). */
export function pickMyPerson(name, opts) {
  return db.setMyPerson(state.groupId, name, opts).then(() => true, (e) => {
    if (e.code === "permission-denied") toast(`"${name}" was just picked by someone else. Choose another name.`, { error: true });
    else fail("Could not save")(e);
    return false;
  });
}

export const balancesOf = () => computeBalances(countedBills(), countedPayments());
export const allSquare = (net) => net.every((n) => n.amount === 0);

/** "You owe Panda" / "Peach owes you" / "Peach owes Panda", from the viewer's point of view. */
export const oweSentence = (from, to, me) =>
  from === me ? ["You owe ", h("b", {}, to)] :
  to === me ? [h("b", {}, from), " owes you"] :
  [h("b", {}, from), " owes ", h("b", {}, to)];

export const paidSentence = (from, to, me) =>
  from === me ? ["You paid ", h("b", {}, to)] :
  to === me ? [h("b", {}, from), " paid you"] :
  [h("b", {}, from), " paid ", h("b", {}, to)];

/** "You owe Alex $20.00" / "You're owed $35.00" / "Sam owes Alex $20.00" for one bill. */
export function billLine(bill, me) {
  const s = computeSplit(bill);
  if (me && me === bill.paid_by) {
    const owed = s.per_person.reduce((sum, p) => sum + (p.name === me ? 0 : p.total), 0);
    return `You paid · you're owed ${money(owed)}`;
  }
  const mine = me && s.per_person.find((p) => p.name === me);
  if (mine?.total) return `You owe ${bill.paid_by} ${money(mine.total)}`;
  return `Paid by ${bill.paid_by} · ${money(s.grand_total)}`;
}

/** "Waiting for Sam" / "Waiting for Sam and Jo" for a bill that isn't approved yet. */
export function waitingText(a) {
  const names = a.people.filter((p) => p.state !== "approved" && p.state !== "no-account").map((p) => p.name);
  if (!names.length) return "";
  return `Waiting for ${names.length > 2 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names.join(" and ")}`;
}

const goToBill = (id) => { showView("bills"); openBill(id); enterDetail(); };

export function renderBalances() {
  const me = myPerson();
  const bills = currentBills();
  const pending = pendingBills(bills);
  const { net, transfers } = computeBalances(countedBills(bills), countedPayments());
  const parts = [];

  if (!me) parts.push(whoAmICard());
  const needs = needsYouCard(pending, me);
  if (needs) parts.push(needs);

  if (allSquare(net)) {
    parts.push(h("div", { class: "empty compact" },
      h("h2", {}, "All square 🎉"),
      h("p", {}, pending.length ? "Nothing approved is outstanding." : "No outstanding balances.")));
  } else {
    if (me) {
      const mine = net.find((n) => n.name === me)?.amount || 0;
      parts.push(h("div", { class: "bal-headline " + (mine < 0 ? "owe" : mine > 0 ? "owed" : "") },
        h("div", { class: "bal-headline-label" }, mine < 0 ? "You owe" : mine > 0 ? "You're owed" : "You're all square"),
        mine ? h("div", { class: "bal-headline-amount" }, money(Math.abs(mine))) : null));
    }

    // Transfers involving the viewer first.
    const mineFirst = [...transfers].sort((a, b) => (b.from === me || b.to === me) - (a.from === me || a.to === me));
    parts.push(h("div", { class: "card" },
      h("div", { class: "card-title" }, "Settle up"),
      h("p", { class: "hint" }, "When someone pays back, record it here, in full or in part. It counts once the person paid confirms it, and once everyone is square the open bills are marked settled for you."),
      h("div", { class: "bal-list" },
        mineFirst.map((t) => h("div", { class: "bal-row transfer" + (t.from === me || t.to === me ? " mine" : "") },
          h("span", { class: "bal-text" }, ...oweSentence(t.from, t.to, me)),
          h("span", { class: "bal-right" },
            h("span", { class: t.from === me ? "neg" : t.to === me ? "pos" : "amt" }, money(t.amount)),
            h("button", { class: "btn small", onclick: () => openPayment(t) }, "Record payment"))))
      )
    ));

    parts.push(h("div", { class: "card" },
      h("div", { class: "card-title" }, "Net balance"),
      h("div", { class: "bal-list" },
        net.filter((n) => n.amount !== 0).map((n) => h("div", { class: "bal-row" + (n.name === me ? " mine" : "") },
          h("span", {}, n.name === me ? `You (${n.name})` : n.name),
          h("span", { class: n.amount >= 0 ? "pos" : "neg" },
            n.name === me
              ? (n.amount >= 0 ? `are owed ${money(n.amount)}` : `owe ${money(-n.amount)}`)
              : (n.amount >= 0 ? `is owed ${money(n.amount)}` : `owes ${money(-n.amount)}`))))
      )
    ));
  }

  const waiting = pending.filter((b) => !["approve", "reapprove"].includes(approvalFor(b).mine));
  if (waiting.length) parts.push(waitingCard(waiting, me));
  parts.push(paymentsCard(me));
  $("#balances").replaceChildren(...parts);
  renderBadges();
}

/** Bills waiting on the signed-in user's approval, and payments they need to confirm. */
function needsYouCard(pending, me) {
  const toApprove = pending.filter((b) => ["approve", "reapprove"].includes(approvalFor(b).mine));
  const toConfirm = paymentsToConfirm();
  if (!toApprove.length && !toConfirm.length) return null;
  return h("div", { class: "card needs-you" },
    h("div", { class: "card-title" }, "Needs you"),
    h("div", { class: "bal-list" },
      toApprove.map((b) => h("div", { class: "bal-row stack-phone" },
        h("span", { class: "bal-text" },
          h("b", {}, b.name), h("span", { class: "muted block" },
            (approvalFor(b).mine === "reapprove" ? "Changed since you approved · " : "") + billLine(b, me))),
        h("span", { class: "bal-right" },
          h("button", { class: "btn small primary", onclick: () => goToBill(b.id) }, "Review & approve")))),
      toConfirm.map((p) => h("div", { class: "bal-row stack-phone" },
        h("span", { class: "bal-text" }, ...paidSentence(p.from, p.to, me), " ", h("b", {}, money(p.amount)),
          h("span", { class: "muted block" }, `${fmtDate(p.date)}${p.note ? ` · ${p.note}` : ""} · did it arrive?`)),
        h("span", { class: "bal-right" },
          h("button", { class: "btn small ghost", onclick: () => removePayment(p, { reject: true }) }, "Didn't get it"),
          h("button", { class: "btn small primary", onclick: () => confirmPayment(p) }, "Confirm"))))));
}

/** Open bills that don't count yet because someone else hasn't approved them. */
function waitingCard(bills, me) {
  return h("div", { class: "card" },
    h("div", { class: "card-title" }, "Waiting for approval"),
    h("p", { class: "hint" }, "Not counted above until everyone on the bill approves its split."),
    h("div", { class: "bal-list" },
      bills.map((b) => {
        const a = approvalFor(b);
        return h("button", { class: "bal-row bal-link", type: "button", onclick: () => goToBill(b.id) },
          h("span", { class: "bal-text" }, h("b", {}, b.name), h("span", { class: "muted block" }, billLine(b, me))),
          h("span", { class: "pill wait" }, a.mine === "pick-name" ? "Pick your name" : waitingText(a)));
      })));
}

/** Small counts on the tabs: bills to approve (Bills) and payments to confirm (Balances). */
export function renderBadges() {
  const set = (id, n) => { const el = $(id); el.textContent = n; el.hidden = !n; };
  if (!state.groupId || !state.billsLoaded) { set("#badge-bills", 0); set("#badge-balances", 0); return; }
  set("#badge-bills", pendingBills().filter((b) => ["approve", "reapprove"].includes(approvalFor(b).mine)).length);
  set("#badge-balances", paymentsToConfirm().length);
}

/** Buttons for the names the user can pick; one matching their Google first name is highlighted. */
export function personChoices(onPicked = () => {}) {
  const people = availablePeople();
  const mine = db.displayName(state.user).toLowerCase();
  const guess = people.find((p) => p.toLowerCase() === mine);
  if (!people.length) return h("p", { class: "hint" }, "Every name is already taken. Add yours below.");
  return h("div", { class: "chips" },
    people.map((p) => h("button", {
      type: "button",
      class: "btn" + (p === guess ? " primary" : ""),
      onclick: async () => { if (await pickMyPerson(p)) onPicked(); },
    }, p)));
}

export function whoAmICard() {
  return h("div", { class: "card whoami" },
    h("div", { class: "card-title" }, "Which name is you?"),
    h("p", { class: "hint" }, "Pick your name on bills so you can approve them, and so Balances can say “you owe” and “owes you”. Names other members picked aren't shown. You can change it under Household."),
    personChoices()
  );
}

// ---- ask a new member which name is theirs

export const WHOAMI_LATER = "cartsplit.whoami-later.";

/** Once the household and its bills have loaded: ask a member who hasn't picked their name yet. */
export function maybeAskWhoAmI() {
  const dlg = $("#whoami-dialog");
  if (!state.groupId || !state.billsLoaded || myPerson() || dlg.open || document.querySelector("dialog[open]")) return;
  if (pref.get(WHOAMI_LATER + state.groupId)) return;
  openWhoAmI();
}

export function openWhoAmI() {
  renderWhoAmIDialog();
  $("#whoami-dialog").showModal();
}

export function renderWhoAmIDialog() {
  const g = group();
  $("#whoami-text").textContent = `Pick your name on the bills in ${g?.name ? `“${g.name}”` : "this household"}. `
    + "You approve bills under this name, and Balances shows what you owe and what you're owed. Names other members already picked aren't shown.";
  $("#whoami-choices").replaceChildren(personChoices(() => $("#whoami-dialog").close()));
}

export function paymentsCard(me) {
  const byDate = (a, b) => (b.date || "").localeCompare(a.date || "") || (b.created_at?.seconds || 0) - (a.created_at?.seconds || 0);
  const open = state.payments.filter((p) => !p.settled).sort(byDate);
  const old = state.payments.filter((p) => p.settled).sort(byDate);
  const uid = state.user?.uid;
  const row = (p) => {
    const st = p.settled ? null : paymentState(p);
    const canRemove = !p.settled && (p.created_by === uid || (me && (p.from === me || p.to === me)));
    const status = !st ? null
      : st.state === "waiting" ? (st.uid === uid ? "Waiting for you to confirm" : `Waiting for ${p.to} to confirm`)
      : st.state === "unclaimed" ? `Counts once whoever is ${p.to} picks their name`
      : null;
    return h("div", { class: "pay-row" + (p.settled ? " settled" : "") + (status ? " pending" : "") },
      h("span", { class: "pay-date" }, fmtDate(p.date)),
      h("span", { class: "pay-text" }, ...paidSentence(p.from, p.to, me),
        p.note ? h("span", { class: "muted" }, ` · ${p.note}`) : null,
        status ? h("span", { class: "pay-status" }, status) : null),
      h("span", { class: "pay-amt" }, money(p.amount)),
      h("span", { class: "pay-actions" },
        p.settled ? h("span", { class: "badge" }, "Settled") : null,
        st?.uid === uid ? h("button", { class: "btn small primary", onclick: () => confirmPayment(p) }, "Confirm") : null,
        canRemove ? h("button", { class: "icon-btn", title: "Delete payment", "aria-label": "Delete payment", onclick: () => removePayment(p) }, "×") : null));
  };

  return h("div", { class: "card" },
    h("div", { class: "card-title row" },
      h("span", {}, "Payments"),
      h("button", { class: "btn small", onclick: () => openPayment(null) }, "+ Record payment")),
    open.length ? h("div", { class: "pay-list" }, open.map(row))
      : h("p", { class: "hint" }, "No payments since everyone was last square."),
    old.length ? h("details", { class: "pay-older" },
      h("summary", {}, `Earlier payments (${old.length})`),
      h("div", { class: "pay-list" }, old.map(row))) : null
  );
}

export const fmtDate = (iso) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso || "")) return iso || "";
  return new Date(iso + "T00:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
};

export function removePayment(p, { reject = false } = {}) {
  const msg = reject
    ? `Remove ${p.from}'s payment of ${money(p.amount)}? Do this if the money never arrived; ${p.from} still owes it.`
    : `Delete the payment of ${money(p.amount)} from ${p.from} to ${p.to}?`;
  if (!confirm(msg)) return;
  db.deletePayment(state.groupId, p.id).catch(fail("Could not delete payment"));
}

export function confirmPayment(p) {
  const gid = state.groupId;
  db.confirmPayment(gid, p.id)
    .then(() => { if (state.groupId === gid) settleIfSquare(); })
    .catch(fail("Could not confirm payment"));
  toast(`Confirmed: ${p.from} paid you ${money(p.amount)}`);
}

// ---- record a payment

/** Opens the payment form, prefilled from a settle-up row ({from, to, amount}) or blank. */
export function openPayment(t) {
  const people = knownPeople();
  const me = myPerson();
  const from = t?.from || me || people[0] || "";
  const to = t?.to || people.find((p) => p !== from) || "";
  const opts = (sel) => people.map((p) => h("option", { value: p, selected: p === sel }, p === me ? `${p} (you)` : p));
  $("#pay-from").replaceChildren(...opts(from));
  $("#pay-to").replaceChildren(...opts(to));
  $("#pay-amount").value = t ? t.amount.toFixed(2) : "";
  $("#pay-date").value = todayISO();
  $("#pay-note").value = "";
  renderPaymentHint();
  $("#payment-dialog").showModal();
  if (!t) $("#pay-amount").focus();
}

/** Would a payment to `to` recorded now count straight away, or wait for `to` to confirm? */
const needsConfirmation = (to) =>
  paymentStatus({ to, created_by: state.user?.uid }, group()).state !== "confirmed";

/** Under the form: how much is owed between the two people picked, and what the amount entered does. */
export function renderPaymentHint() {
  const from = $("#pay-from").value, to = $("#pay-to").value;
  const amount = Number($("#pay-amount").value) || 0;
  const hint = $("#pay-owed");
  if (!from || from === to) { hint.textContent = "Pick two different people."; return; }
  const owed = balancesOf().transfers.find((t) => t.from === from && t.to === to)?.amount || 0;
  const confirmNote = needsConfirmation(to) ? ` It counts once ${to} confirms it.` : "";
  if (!owed) { hint.textContent = `${from} doesn't owe ${to} anything right now.` + confirmNote; return; }
  const left = Math.round((owed - amount) * 100) / 100;
  hint.textContent = `${from} owes ${to} ${money(owed)}. ` + (
    amount <= 0 ? "Enter less to record a partial payment." :
    left > 0 ? `Partial payment: ${money(left)} still owed after this.` :
    left === 0 ? "Pays it off in full." :
    `That's ${money(-left)} more than owed.`) + confirmNote;
}

export function savePayment(e) {
  e.preventDefault();
  const gid = state.groupId;
  const from = $("#pay-from").value, to = $("#pay-to").value;
  const amount = Math.round(Number($("#pay-amount").value) * 100) / 100;
  if (!from || !to || from === to) { toast("Pick two different people.", { error: true }); return; }
  if (!(amount > 0)) { toast("Enter an amount above $0.", { error: true }); return; }
  $("#payment-dialog").close();
  toast(`Recorded: ${from} paid ${to} ${money(amount)}.` + (needsConfirmation(to) ? ` It counts once ${to} confirms it.` : ""));
  db.addPayment(gid, { from, to, amount, date: $("#pay-date").value || todayISO(), note: $("#pay-note").value })
    .then(() => { if (state.groupId === gid) settleIfSquare(); })
    .catch(fail("Could not record payment"));
}

/**
 * After a payment counts: if nobody owes anyone any more, mark the counted bills and payments
 * settled. Bills and payments still waiting for approval are left as they are.
 */
export function settleIfSquare() {
  const bills = countedBills();
  const payments = countedPayments();
  if (!allSquare(computeBalances(bills, payments).net)) return;
  const paymentIds = payments.filter((p) => !p.settled).map((p) => p.id);
  if (!paymentIds.length) return;
  const billIds = bills.filter((b) => !b.settled && b.paid_by).map((b) => b.id);
  flushSave();
  const rev = nextRev();
  if (state.bill && billIds.includes(state.bill.id)) {
    state.bill.settled = true;
    state.billRev = rev;
    renderSettled(state.bill);
  }
  db.settleAll(state.groupId, billIds, paymentIds, rev)
    .then(() => toast(`Everyone's square 🎉 ${billIds.length} bill${billIds.length === 1 ? "" : "s"} marked settled.`))
    .catch(fail("Could not mark bills settled"));
}

/** The which-name-is-you and payment dialogs. */
export function wireBalances() {
  $("#whoami-later").addEventListener("click", () => {
    pref.set(WHOAMI_LATER + state.groupId, "1"); // don't ask again on this device; Balances still offers it
    $("#whoami-dialog").close();
  });
  $("#whoami-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("#whoami-new").value.trim();
    if (!name) return;
    if (takenByOthers().has(name)) { toast(`"${name}" is already someone else's name.`, { error: true }); return; }
    if (await pickMyPerson(name, { addToPeople: true })) {
      $("#whoami-new").value = "";
      $("#whoami-dialog").close();
    }
  });
  $("#payment-form").addEventListener("submit", savePayment);
  $("#pay-cancel").addEventListener("click", () => $("#payment-dialog").close());
  for (const id of ["#pay-from", "#pay-to", "#pay-amount"]) $(id).addEventListener("input", renderPaymentHint);
}
