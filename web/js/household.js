// The Household dialog: members, invites, your name on bills, your other households, leaving.
// Also the New household dialog: anyone can create households of their own, including members
// who joined someone else's through an invite.

import * as db from "./db.js";
import { $, fail, group, h, money, state, toast } from "./core.js";
import { flushSave } from "./bill-view.js";
import { uploadFiles } from "./import.js";
import { balancesOf, knownPeople, myPerson, pendingBills, pickMyPerson, takenByOthers } from "./balances.js";
import { leftByMe, selectGroup, stopGroupWatch } from "./app.js";

// --------------------------------------------------------------------------- household dialog

export function renderHousehold() {
  const g = group();
  if (!g) return;
  if (document.activeElement !== $("#hh-name")) $("#hh-name").value = g.name;
  const me = state.user?.uid;
  const isOwner = g.createdBy === me;
  $("#hh-members").replaceChildren(...(g.members || []).map((uid) => {
    const name = g.memberNames?.[uid] || "Member";
    return h("li", {},
      h("span", {}, name),
      uid === me ? h("span", { class: "muted" }, "(you)") : null,
      uid === g.createdBy ? h("span", { class: "badge" }, "owner") : null,
      isOwner && uid !== me
        ? h("button", { class: "btn small danger", onclick: () => removeMember(uid, name) }, "Remove") : null);
  }));
  $("#hh-owner-hint").hidden = !isOwner || (g.members || []).length < 2;

  // Every household this user is in, to switch between them.
  $("#hh-groups").replaceChildren(...state.groups.map((x) => {
    const n = (x.members || []).length;
    const role = x.createdBy === me ? "owner" : "member";
    return h("li", { class: x.id === g.id ? "current" : "" },
      h("span", { class: "hh-g-name" }, x.name),
      h("span", { class: "muted" }, `${n} ${n === 1 ? "member" : "members"} · you're ${role === "owner" ? "the owner" : "a member"}`),
      x.id === g.id ? h("span", { class: "badge" }, "open")
        : h("button", { class: "btn small", type: "button", onclick: () => switchTo(x.id) }, "Open"));
  }));

  const mine = myPerson();
  const taken = takenByOthers();
  $("#hh-me").replaceChildren(
    h("option", { value: "" }, "Not set"),
    ...knownPeople().map((p) => h("option", { value: p, selected: p === mine, disabled: taken.has(p) },
      taken.has(p) ? `${p} (${taken.get(p)})` : p)));
}

export async function removeMember(uid, name) {
  const g = group();
  if (!g || !confirm(`Remove ${name} from "${g.name}"? They lose access to its bills right away. `
    + "Their name stays on existing bills, and invite links that haven't been used are cancelled.")) return;
  try {
    await db.removeMember(g.id, uid);
    toast(`${name} was removed from the household.`);
  } catch (e) { fail("Could not remove member")(e); }
}

async function switchTo(gid) {
  $("#household-dialog").close();
  await selectGroup(gid);
}

/** The New household dialog. */
export function openNewHousehold() {
  $("#newhh-name").value = "";
  $("#newhh-people").value = db.displayName();
  if ($("#household-dialog").open) $("#household-dialog").close();
  $("#newhh-dialog").showModal();
  $("#newhh-name").focus();
}

/**
 * Creates an invite and shows its link. The link only works once the invite reaches the server,
 * so it isn't shown before then. On a slow or dropped connection that can take a while (the
 * write waits and retries), so the button says it's working instead of looking dead.
 */
async function createInviteLink() {
  const btn = $("#hh-invite");
  if (btn.disabled) return;
  const gid = state.groupId;
  btn.disabled = true;
  btn.textContent = "Creating link…";
  const slow = setTimeout(() => {
    btn.textContent = "Waiting for connection…";
    toast("Can't reach the server yet. The invite link will appear as soon as it's saved.");
  }, 6000);
  try {
    const link = await db.createInvite(gid, group()?.name);
    if ($("#household-dialog").open && state.groupId === gid) {
      $("#hh-invite-link").value = link;
      $("#hh-invite-out").hidden = false;
      $("#hh-invite-link").select();
    } else {
      // Saved after the dialog was closed: still hand over the link.
      toast("Invite link ready", { action: { label: "Copy", fn: () => copyText(link) } });
    }
  } catch (e) {
    if (e.code === "permission-denied") {
      toast("Couldn't create the invite: the server doesn't have you as a member of this household. "
        + "Reload the page. On the local emulator this happens after it restarts, which wipes its data.", { error: true });
      console.error(e);
    } else {
      fail("Could not create invite")(e);
    }
  } finally {
    clearTimeout(slow);
    btn.disabled = false;
    btn.textContent = "Create invite link";
  }
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const el = $("#hh-invite-link");
    el.value = text; el.select(); document.execCommand("copy");
  }
  toast("Invite link copied");
}

export function openHousehold() {
  $("#hh-invite-out").hidden = true;
  renderHousehold();
  $("#household-dialog").showModal();
}

/** Household dialog controls. */
export function wireHousehold() {
  $("#btn-household").addEventListener("click", openHousehold);
  $("#hh-name").addEventListener("change", (e) => {
    const name = e.target.value.trim();
    if (name) db.updateGroup(state.groupId, { name }).catch(fail("Rename failed"));
  });
  $("#hh-invite").addEventListener("click", createInviteLink);
  $("#hh-invite-copy").addEventListener("click", () => copyText($("#hh-invite-link").value));
  $("#hh-new").addEventListener("click", openNewHousehold);
  $("#newhh-cancel").addEventListener("click", () => $("#newhh-dialog").close());
  $("#newhh-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("#newhh-name").value.trim();
    if (!name) return;
    const people = $("#newhh-people").value.split(",").map((x) => x.trim()).filter(Boolean);
    const btn = $("#newhh-create");
    btn.disabled = true;
    try {
      const gid = await db.createGroup(name, people);
      $("#newhh-dialog").close();
      toast(`Created "${name}". Invite people from Household.`);
      await selectGroup(gid);
    } catch (err) {
      fail("Could not create household")(err);
    } finally {
      btn.disabled = false;
    }
  });
  $("#hh-import").addEventListener("change", (e) => {
    const files = [...e.target.files];
    e.target.value = "";
    $("#household-dialog").close();
    uploadFiles(files);
  });
  $("#hh-leave").addEventListener("click", async () => {
    const g = group();
    const others = (g?.members || []).filter((uid) => uid !== state.user.uid);
    // An owner who leaves hands the household to another member, so someone can still remove people.
    const heir = g.createdBy === state.user.uid ? others[0] || null : null;
    // Say what's still open, so nobody walks away from money by accident.
    const me = myPerson();
    const mine = me ? balancesOf().net.find((n) => n.name === me)?.amount || 0 : 0;
    const owing = mine < 0 ? `You still owe ${money(-mine)} here. ` : mine > 0 ? `You're still owed ${money(mine)} here. ` : "";
    const waiting = pendingBills().length;
    const open = waiting ? `${waiting} bill${waiting === 1 ? " is" : "s are"} still waiting for approval. ` : "";
    const msg = !others.length
      ? `You're the only member of "${g.name}". If you leave, nobody can open its bills again. Leave anyway?`
      : `Leave "${g.name}"? ${owing}${open}${heir ? `${g.memberNames?.[heir] || "Another member"} becomes the owner. ` : ""}`
        + "Your name stays on its bills, and you'll need a new invite link to come back.";
    if (!confirm(msg)) return;
    flushSave();
    const gid = state.groupId;
    leftByMe.add(gid);
    stopGroupWatch(); // we're about to lose read access
    try {
      await db.leaveGroup(gid, heir);
      $("#household-dialog").close();
    } catch (e) {
      leftByMe.delete(gid);
      fail("Could not leave")(e);
      state.groupId = null;
      await selectGroup(gid);
    }
  });
  $("#hh-me").addEventListener("change", async (e) => {
    if (!(await pickMyPerson(e.target.value || null))) renderHousehold();
  });
}
