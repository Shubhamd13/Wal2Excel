// CartSplit: vanilla JS frontend on Firebase (Auth + Firestore). No server: the split math
// runs in the browser (split.js) and bills live in Firestore under the user's household.
//
// This file is the entry point: sign-in, invites, and which household is open. The rest lives in
//   core.js       shared state and DOM helpers
//   bill-view.js  the bill list and editor, and saving
//   balances.js   who owes whom, payments, "which name is you"
//   household.js  the Household dialog
//   import.js     .xlsx / store.json import, lazy-loaded Excel library
//   layout.js     tabs, phone layout, install prompts

import * as db from "./db.js";
import { $, fail, group, h, pref, state, toast } from "./core.js";
import { flushSave, onBills, renderApproval, renderBill, renderRoster, renderSettled, renderSidebar, wireBillView } from "./bill-view.js";
import { wireImport } from "./import.js";
import { myPerson, renderBalances, renderWhoAmIDialog, wireBalances } from "./balances.js";
import { wireLayout } from "./layout.js";
import { openNewHousehold, renderHousehold, wireHousehold } from "./household.js";

export const GROUP_PREF = "cartsplit.group";

let loadingTimer;
export function showScreen(name) {
  for (const s of ["loading", "signin", "invite", "onboard"]) $(`#screen-${s}`).hidden = s !== name;
  if (name !== "invite") inviteShownFor = null;
  $("#screen-app").hidden = name !== "app";
  clearTimeout(loadingTimer);
  clearTimeout(window.__bootTimer);
  if (name === "loading") {
    $("#loading-msg").textContent = "Loading…";
    $("#loading-help").hidden = true;
    loadingTimer = setTimeout(() => loadingProblem(
      "Still connecting to the database… Check your internet connection, then reload."), 15000);
  }
}

/** Shows a problem on the loading screen (errors there used to be invisible). */
export function loadingProblem(msg) {
  if ($("#screen-loading").hidden) return false;
  clearTimeout(loadingTimer);
  $("#loading-msg").textContent = msg;
  $("#loading-help").hidden = false;
  return true;
}

// --------------------------------------------------------------------------- auth & households

let unsubGroups = null, unsubBills = null, unsubPayments = null;

/** Stops listening to the current household's bills and payments. */
export function stopGroupWatch() {
  unsubBills?.(); unsubBills = null;
  unsubPayments?.(); unsubPayments = null;
  state.payments = [];
}
let pendingJoin = db.parseJoinHash();   // {gid, code} from an invite link, until accepted or declined
let invitePreview = null;               // Promise of db.getInvite() for pendingJoin
let inviteShownFor = null;              // the pendingJoin the invite screen is showing
let joiningNow = false;
let knownGroups = new Map();            // id -> name from the last server snapshot (to notice removals)
export const leftByMe = new Set();             // households this tab left on purpose

export function loadInvitePreview() {
  if (!pendingJoin) return Promise.resolve(null);
  return (invitePreview ||= db.getInvite(pendingJoin.gid, pendingJoin.code)
    .catch((e) => { console.error(e); return { error: true }; }));
}

/** "Alex invited you to join <b>Apartment 4B</b> on CartSplit." */
export const inviteSentence = (p) => [
  p?.inviterName ? `${p.inviterName} invited you to join ` : "You've been invited to join ",
  h("b", {}, p?.groupName || "a household"), " on CartSplit.",
];

export function renderSigninNote() {
  const note = $("#signin-join-note");
  note.hidden = !pendingJoin;
  if (!pendingJoin) return;
  note.textContent = "Sign in to join the household you were invited to.";
  const join = pendingJoin;
  loadInvitePreview().then((p) => {
    if (pendingJoin !== join || state.user) return;
    if (!p) note.textContent = "This invite link isn't valid any more. Ask for a new one.";
    else if (p.expired) note.textContent = "This invite link has expired. Ask for a new one.";
    else if (!p.error) note.replaceChildren(...inviteSentence(p), " Sign in with Google to accept.");
  });
}

// An invite link pasted into a tab that already has CartSplit open only changes the #hash.
addEventListener("hashchange", () => {
  const join = db.parseJoinHash();
  if (!join) return;
  pendingJoin = join;
  invitePreview = null;
  inviteShownFor = null;
  if (!state.user) renderSigninNote();
  else if (unsubGroups) onGroups(state.groups, { fromCache: false });
});

export function clearPendingJoin() {
  pendingJoin = null;
  invitePreview = null;
  history.replaceState(null, "", location.pathname + location.search);
}

db.onAuth((user) => {
  state.user = user;
  unsubGroups?.(); unsubGroups = null;
  stopGroupWatch();
  state.groups = []; state.groupId = null; state.bills = new Map(); state.bill = null; state.billsLoaded = false;
  knownGroups = new Map();
  if (!user) {
    renderSigninNote();
    showScreen("signin");
    return;
  }
  $("#hh-account").textContent = `Signed in as ${user.displayName || ""}${user.email ? ` (${user.email})` : ""}`;
  const photo = $("#user-photo");
  photo.hidden = !user.photoURL;
  if (user.photoURL) photo.src = user.photoURL;
  showScreen("loading");
  unsubGroups = db.watchGroups(onGroups, (e) => {
    console.error(e);
    const msg = `Could not load your households: ${e.message || e}`;
    if (!loadingProblem(msg)) toast(msg, { error: true });
  });
});

export async function onGroups(groups, { fromCache }) {
  state.groups = groups.sort((a, b) => a.name.localeCompare(b.name));
  // The offline cache can be empty or stale on first load; wait for the server before deciding
  // that the user has no household or isn't yet a member of the one they were invited to.
  if (fromCache && (pendingJoin || !groups.length)) return;
  if (!fromCache) noticeRemovals(groups);

  // An invite link: show what it's for and let the user choose, instead of joining blindly.
  if (pendingJoin) {
    if (groups.some((g) => g.id === pendingJoin.gid)) {
      if (!joiningNow) toast("You're already in this household.");
      clearPendingJoin();
    } else {
      showInvite();
      return;
    }
  }

  if (!state.groups.length) {
    if (state.groupId) { stopGroupWatch(); state.groupId = null; }
    $("#onboard-people").value ||= db.displayName(state.user);
    showScreen("onboard");
    return;
  }

  showScreen("app");
  const wanted = [state.groupId, pref.get(GROUP_PREF), state.groups[0].id].find((id) => id && state.groups.some((g) => g.id === id));
  renderGroupSelect(wanted);
  if (wanted !== state.groupId) await selectGroup(wanted);
  else {
    renderRoster();
    // Names picked as "me" decide who approves what, and who may settle a bill.
    renderSidebar();
    if (state.bill) { renderSettled(state.bill); renderApproval(); }
    if ($("#household-dialog").open) renderHousehold();
    if (state.view === "balances") renderBalances(); // "this name is me" may have changed
    if ($("#whoami-dialog").open) {
      if (myPerson()) $("#whoami-dialog").close();
      else renderWhoAmIDialog(); // someone else may have just taken a name
    }
  }
}

/** Tells the user when a household disappears from their list without them leaving it. */
export function noticeRemovals(groups) {
  const now = new Map(groups.map((g) => [g.id, g.name]));
  for (const [id, name] of knownGroups) {
    if (!now.has(id) && !leftByMe.has(id)) toast(`You were removed from "${name}".`, { error: true });
  }
  knownGroups = now;
}

export async function showInvite() {
  const join = pendingJoin;
  if (inviteShownFor === join) return;
  showScreen("invite");
  inviteShownFor = join;
  $("#invite-title").textContent = "You're invited";
  $("#invite-text").textContent = "Loading the invite…";
  $("#invite-hint").hidden = false;
  $("#invite-join").hidden = true;
  $("#invite-decline").textContent = "Not now";
  const p = await loadInvitePreview();
  if (pendingJoin !== join) return;
  if (!p || p.expired) {
    $("#invite-title").textContent = p ? "This invite link has expired" : "This invite link isn't valid";
    $("#invite-text").textContent = "Ask whoever sent it for a new one.";
    $("#invite-hint").hidden = true;
    $("#invite-decline").textContent = "Continue";
    return;
  }
  $("#invite-text").replaceChildren(...(p.error ? ["Couldn't load the invite details, but you can still try to join."] : inviteSentence(p)));
  $("#invite-join").hidden = false;
}

export async function acceptInvite() {
  const join = pendingJoin;
  if (!join || joiningNow) return;
  joiningNow = true;
  $("#invite-join").disabled = true;
  try {
    await db.joinGroup(join.gid, join.code);
    pref.set(GROUP_PREF, join.gid);
    toast("Joined the household 🎉");
    // The groups listener shows the household once the server confirms it.
    if (pendingJoin === join) { clearPendingJoin(); showScreen("loading"); }
  } catch (e) {
    console.error(e);
    toast("Couldn't join: the invite link is invalid or has expired. Ask for a new one.", { error: true });
  } finally {
    joiningNow = false;
    $("#invite-join").disabled = false;
  }
}

export function declineInvite() {
  clearPendingJoin();
  onGroups(state.groups, { fromCache: false });
}

export const NEW_GROUP = "__new__";

/** The household switcher in the top bar. Its last option creates a new household. */
export function renderGroupSelect(selected) {
  const sel = $("#group-select");
  sel.replaceChildren(
    ...state.groups.map((g) => h("option", { value: g.id, selected: g.id === selected }, g.name)),
    h("option", { value: NEW_GROUP }, "+ New household…"));
}

export async function selectGroup(gid) {
  await flushSave();
  stopGroupWatch();
  state.groupId = gid;
  pref.set(GROUP_PREF, gid);
  state.bills = new Map();
  state.billsLoaded = false;
  state.bill = null;
  renderGroupSelect(gid);
  renderRoster();
  renderSidebar();
  renderBill();
  watchBillsWithRetry(gid);
  watchPaymentsWithRetry(gid);
}

// Right after joining or creating a household the rules may not see the membership yet, so a
// refused listener is retried a few times before reporting the error.
export const retryDenied = (gid, attempt, again, what) => (e) => {
  if (e.code === "permission-denied" && attempt < 4 && state.groupId === gid) {
    setTimeout(() => { if (state.groupId === gid) again(gid, attempt + 1); }, 1000 * (attempt + 1));
  } else {
    fail(`Could not load ${what}`)(e);
  }
};

export function watchBillsWithRetry(gid, attempt = 0) {
  unsubBills = db.watchBills(gid, onBills, retryDenied(gid, attempt, watchBillsWithRetry, "bills"));
}

export function watchPaymentsWithRetry(gid, attempt = 0) {
  unsubPayments = db.watchPayments(gid, (payments) => {
    if (state.groupId !== gid) return;
    state.payments = payments;
    if (state.view === "balances") renderBalances();
  }, retryDenied(gid, attempt, watchPaymentsWithRetry, "payments"));
}

/** Sign-in, onboarding and invites. */
export function wire() {
  $("#btn-signin").addEventListener("click", () => db.signIn().catch((e) => {
    if (e.code !== "auth/popup-closed-by-user" && e.code !== "auth/cancelled-popup-request") fail("Sign-in failed")(e);
  }));
  document.querySelectorAll('[data-action="signout"]').forEach((b) => b.addEventListener("click", async () => {
    flushSave();
    $("#household-dialog").close();
    await db.signOut();
  }));
  db.redirectResult().catch(fail("Sign-in failed"));
  $("#signin-emulator").hidden = !db.USING_EMULATOR;
  $("#emulator-banner").hidden = !db.USING_EMULATOR;
  $("#onboard-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const people = $("#onboard-people").value.split(",").map((s) => s.trim()).filter(Boolean);
    try {
      const gid = await db.createGroup($("#onboard-name").value, people);
      pref.set(GROUP_PREF, gid);
    } catch (err) { fail("Could not create household")(err); }
  });
  $("#invite-join").addEventListener("click", acceptInvite);
  $("#invite-decline").addEventListener("click", declineInvite);
  $("#group-select").addEventListener("change", (e) => {
    if (e.target.value === NEW_GROUP) {
      e.target.value = state.groupId; // stay on this household unless one is created
      openNewHousehold();
    } else {
      selectGroup(e.target.value);
    }
  });
}

wire();
wireLayout();
wireBillView();
wireImport();
wireBalances();
wireHousehold();
