// Firestore security rules tests. Run inside the emulator:
//   npm run test:rules
import { test, before, after, beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import {
  initializeTestEnvironment, assertSucceeds, assertFails,
} from "@firebase/rules-unit-testing";
import {
  doc, getDoc, setDoc, updateDoc, deleteDoc, collection, query, where, getDocs,
  arrayUnion, arrayRemove, deleteField, serverTimestamp, Timestamp,
} from "firebase/firestore";

let env;
const GID = "house1";
const CODE = "a".repeat(24);

before(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-cartsplit",
    firestore: { rules: readFileSync(new URL("../firestore.rules", import.meta.url), "utf8") },
  });
});
after(() => env.cleanup());

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "groups", GID), {
      name: "Home", members: ["alice"], memberNames: { alice: "Alice" }, people: ["Alice", "Bob"],
      createdBy: "alice", createdAt: Timestamp.now(),
    });
    await setDoc(doc(db, "groups", GID, "bills", "b1"), {
      name: "Bill", people: ["Alice"], items: [], extras: [], updated_by: "alice",
    });
    await setDoc(doc(db, "groups", GID, "invites", CODE), {
      createdBy: "alice", createdAt: Timestamp.now(), expiresAt: Timestamp.fromMillis(Date.now() + 86400e3),
    });
    await setDoc(doc(db, "groups", GID, "invites", "e".repeat(24)), {
      createdBy: "alice", createdAt: Timestamp.now(), expiresAt: Timestamp.fromMillis(Date.now() - 1000),
    });
  });
});

const as = (uid) => env.authenticatedContext(uid).firestore();
const anon = () => env.unauthenticatedContext().firestore();
const bill = (uid, extra = {}) => ({ name: "B", people: [], items: [], extras: [], updated_by: uid, ...extra });

test("signed-out users can't read anything", async () => {
  await assertFails(getDoc(doc(anon(), "groups", GID)));
  await assertFails(getDoc(doc(anon(), "groups", GID, "bills", "b1")));
});

test("members read and write their household's bills", async () => {
  const db = as("alice");
  await assertSucceeds(getDoc(doc(db, "groups", GID)));
  await assertSucceeds(getDocs(collection(db, "groups", GID, "bills")));
  await assertSucceeds(setDoc(doc(db, "groups", GID, "bills", "b2"), bill("alice")));
  await assertSucceeds(deleteDoc(doc(db, "groups", GID, "bills", "b1")));
});

test("bill writes must be well-formed and stamped with the writer", async () => {
  const db = as("alice");
  await assertFails(setDoc(doc(db, "groups", GID, "bills", "b2"), bill("mallory")));
  await assertFails(setDoc(doc(db, "groups", GID, "bills", "b2"), { name: "B", updated_by: "alice" }));
});

test("non-members can't read or write bills, or read the household", async () => {
  const db = as("mallory");
  await assertFails(getDoc(doc(db, "groups", GID)));
  await assertFails(getDocs(collection(db, "groups", GID, "bills")));
  await assertFails(setDoc(doc(db, "groups", GID, "bills", "b2"), bill("mallory")));
  await assertFails(deleteDoc(doc(db, "groups", GID, "bills", "b1")));
  await assertFails(getDocs(collection(db, "groups", GID, "invites")));
});

test("anyone holding an invite code can read that invite (to preview it), but not list invites", async () => {
  await assertSucceeds(getDoc(doc(anon(), "groups", GID, "invites", CODE)));
  await assertSucceeds(getDoc(doc(as("mallory"), "groups", GID, "invites", CODE)));
  await assertFails(getDocs(collection(anon(), "groups", GID, "invites")));
  await assertFails(getDocs(collection(as("mallory"), "groups", GID, "invites")));
  await assertSucceeds(getDocs(collection(as("alice"), "groups", GID, "invites")));
});

test("listing my households works; listing all doesn't", async () => {
  await assertSucceeds(getDocs(query(collection(as("alice"), "groups"), where("members", "array-contains", "alice"))));
  await assertFails(getDocs(collection(as("alice"), "groups")));
});

test("create a household only with yourself as the sole member", async () => {
  const ok = { name: "New", members: ["bob"], memberNames: { bob: "Bob" }, people: [], createdBy: "bob", createdAt: serverTimestamp() };
  await assertSucceeds(setDoc(doc(as("bob"), "groups", "g2"), ok));
  await assertFails(setDoc(doc(as("bob"), "groups", "g3"), { ...ok, members: ["bob", "alice"] }));
  await assertFails(setDoc(doc(as("bob"), "groups", "g4"), { ...ok, createdBy: "alice" }));
  await assertFails(setDoc(doc(as("bob"), "groups", "g5"), { ...ok, extra: 1 }));
});

test("join with a valid invite code", async () => {
  await assertSucceeds(updateDoc(doc(as("bob"), "groups", GID), {
    members: arrayUnion("bob"), "memberNames.bob": "Bob", joinCode: CODE,
  }));
  await assertSucceeds(getDocs(collection(as("bob"), "groups", GID, "bills")));
});

test("can't join with a wrong or expired code, or add someone else", async () => {
  const ref = doc(as("bob"), "groups", GID);
  await assertFails(updateDoc(ref, { members: arrayUnion("bob"), "memberNames.bob": "Bob", joinCode: "x".repeat(24) }));
  await assertFails(updateDoc(ref, { members: arrayUnion("bob"), "memberNames.bob": "Bob", joinCode: "e".repeat(24) }));
  await assertFails(updateDoc(ref, { members: arrayUnion("carol"), "memberNames.carol": "C", joinCode: CODE }));
  await assertFails(updateDoc(ref, { members: arrayUnion("bob", "carol"), "memberNames.bob": "Bob", joinCode: CODE }));
  await assertFails(updateDoc(ref, { members: arrayUnion("bob"), "memberNames.bob": "Bob", joinCode: CODE, name: "Pwned" }));
});

test("members edit name/people/own display name, but not membership of others", async () => {
  const ref = doc(as("alice"), "groups", GID);
  await assertSucceeds(updateDoc(ref, { name: "Renamed", people: ["Alice"] }));
  await assertSucceeds(updateDoc(ref, { "memberNames.alice": "Ali" }));
  await assertFails(updateDoc(ref, { members: arrayUnion("mallory") }));
  await assertFails(updateDoc(ref, { "memberNames.mallory": "M" }));
  await assertFails(updateDoc(ref, { createdBy: "mallory" }));
  await assertFails(deleteDoc(ref));
});

test("a member can leave, but can't remove someone else", async () => {
  await env.withSecurityRulesDisabled((ctx) =>
    updateDoc(doc(ctx.firestore(), "groups", GID), { members: ["alice", "bob"], "memberNames.bob": "Bob" }));
  await assertFails(updateDoc(doc(as("bob"), "groups", GID), { members: arrayRemove("alice"), "memberNames.alice": deleteField() }));
  await assertSucceeds(updateDoc(doc(as("bob"), "groups", GID), { members: arrayRemove("bob"), "memberNames.bob": deleteField() }));
  await assertFails(getDocs(collection(as("bob"), "groups", GID, "bills")));
});

test("members create invites with a short expiry; non-members can't", async () => {
  const inv = (days) => ({ createdBy: "alice", createdAt: serverTimestamp(), expiresAt: Timestamp.fromMillis(Date.now() + days * 86400e3) });
  await assertSucceeds(setDoc(doc(as("alice"), "groups", GID, "invites", "c".repeat(24)), inv(7)));
  await assertSucceeds(setDoc(doc(as("alice"), "groups", GID, "invites", "g".repeat(24)), { ...inv(7), groupName: "Home", inviterName: "Alice" }));
  await assertFails(setDoc(doc(as("alice"), "groups", GID, "invites", "h".repeat(24)), { ...inv(7), groupName: 5 }));
  await assertFails(setDoc(doc(as("alice"), "groups", GID, "invites", "d".repeat(24)), inv(365)));
  await assertFails(setDoc(doc(as("alice"), "groups", GID, "invites", "short"), inv(7)));
  await assertFails(setDoc(doc(as("mallory"), "groups", GID, "invites", "f".repeat(24)), { ...inv(7), createdBy: "mallory" }));
});

async function withBobAndCarol() {
  await env.withSecurityRulesDisabled((ctx) => updateDoc(doc(ctx.firestore(), "groups", GID), {
    members: ["alice", "bob", "carol"], "memberNames.bob": "Bob", "memberNames.carol": "Carol",
  }));
}

test("the owner can remove other members; others can't, and the owner can't remove themselves", async () => {
  await withBobAndCarol();
  await assertFails(updateDoc(doc(as("bob"), "groups", GID), { members: arrayRemove("carol"), "memberNames.carol": deleteField() }));
  await assertFails(updateDoc(doc(as("alice"), "groups", GID), { members: arrayRemove("alice", "bob") }));
  await assertFails(updateDoc(doc(as("alice"), "groups", GID), { members: arrayRemove("bob"), "memberNames.carol": "Renamed" }));
  await assertSucceeds(updateDoc(doc(as("alice"), "groups", GID), { members: arrayRemove("bob"), "memberNames.bob": deleteField() }));
  await assertFails(getDocs(collection(as("bob"), "groups", GID, "bills")));
  // ...and cancels outstanding invites so old links can't bring them back.
  await assertSucceeds(deleteDoc(doc(as("alice"), "groups", GID, "invites", CODE)));
  await assertFails(updateDoc(doc(as("bob"), "groups", GID), { members: arrayUnion("bob"), "memberNames.bob": "Bob", joinCode: CODE }));
});

test("an owner who leaves hands ownership to a remaining member; nobody else can take it", async () => {
  await withBobAndCarol();
  await assertFails(updateDoc(doc(as("bob"), "groups", GID), { members: arrayRemove("bob"), "memberNames.bob": deleteField(), createdBy: "carol" }));
  await assertFails(updateDoc(doc(as("alice"), "groups", GID), { members: arrayRemove("alice"), "memberNames.alice": deleteField(), createdBy: "mallory" }));
  await assertSucceeds(updateDoc(doc(as("alice"), "groups", GID), { members: arrayRemove("alice"), "memberNames.alice": deleteField(), createdBy: "carol" }));
  await assertSucceeds(updateDoc(doc(as("carol"), "groups", GID), { members: arrayRemove("bob"), "memberNames.bob": deleteField() }));
});

test("members pick only their own name on bills", async () => {
  const ref = doc(as("alice"), "groups", GID);
  await assertSucceeds(updateDoc(ref, { "personOf.alice": "Alice" }));
  await assertSucceeds(updateDoc(ref, { "personOf.alice": deleteField() }));
  await assertFails(updateDoc(ref, { "personOf.bob": "Bob" }));
  await assertFails(updateDoc(ref, { "personOf.alice": 42 }));
  await assertFails(updateDoc(ref, { personOf: "Alice" }));
  await assertFails(updateDoc(doc(as("bob"), "groups", GID), { "personOf.bob": "Bob" })); // not a member
});

const payment = (uid, extra = {}) => ({
  from: "Bob", to: "Alice", amount: 10, date: "2026-12-01", note: "", settled: false,
  created_by: uid, created_at: serverTimestamp(), ...extra,
});

test("members record, settle and delete payments; non-members can't", async () => {
  const ref = doc(as("alice"), "groups", GID, "payments", "p1");
  await assertSucceeds(setDoc(ref, payment("alice")));
  await assertSucceeds(getDoc(ref));
  await assertSucceeds(updateDoc(ref, { settled: true }));
  await assertFails(updateDoc(ref, { amount: 999 }));
  await assertFails(getDoc(doc(as("bob"), "groups", GID, "payments", "p1")));
  await assertFails(setDoc(doc(as("bob"), "groups", GID, "payments", "p2"), payment("bob")));
  await assertFails(deleteDoc(doc(as("bob"), "groups", GID, "payments", "p1")));
  await assertFails(deleteDoc(ref)); // settled payments stay as history
  await assertSucceeds(setDoc(doc(as("alice"), "groups", GID, "payments", "p3"), payment("alice")));
  await assertSucceeds(deleteDoc(doc(as("alice"), "groups", GID, "payments", "p3")));
});

test("payments must be well-formed", async () => {
  const col = (id) => doc(as("alice"), "groups", GID, "payments", id);
  await assertFails(setDoc(col("a"), payment("bob")));                       // stamped as someone else
  await assertFails(setDoc(col("b"), payment("alice", { amount: 0 })));
  await assertFails(setDoc(col("c"), payment("alice", { amount: "10" })));
  await assertFails(setDoc(col("d"), payment("alice", { to: "Bob" })));       // to yourself
  await assertFails(setDoc(col("e"), payment("alice", { settled: true })));   // born settled
  await assertFails(setDoc(col("f"), payment("alice", { extra: 1 })));
  await assertFails(setDoc(col("g"), payment("alice", { date: "Dec 1" })));
});

test("settling marks a bill settled with a field update", async () => {
  await assertSucceeds(updateDoc(doc(as("alice"), "groups", GID, "bills", "b1"),
    { settled: true, rev: "x:1", updated_by: "alice", updated_at: serverTimestamp() }));
});

const withBobAndCarolNamed = () => env.withSecurityRulesDisabled((ctx) =>
  updateDoc(doc(ctx.firestore(), "groups", GID), {
    members: ["alice", "bob", "carol"], "memberNames.bob": "Bob", "memberNames.carol": "Carol",
    personOf: { alice: "A", carol: "C" },
  }));

test("a name another member picked can't be taken", async () => {
  await withBobAndCarolNamed();
  const bob = doc(as("bob"), "groups", GID);
  await assertFails(updateDoc(bob, { "personOf.bob": "C" }));
  await assertFails(updateDoc(bob, { "personOf.bob": "A" }));
  await assertSucceeds(updateDoc(bob, { "personOf.bob": "B" }));
  await assertSucceeds(updateDoc(doc(as("alice"), "groups", GID), { "personOf.alice": "A", name: "Renamed" })); // keeping your own is fine
  await assertFails(updateDoc(doc(as("carol"), "groups", GID), { "personOf.carol": "B" }));
  // A new name can be added to the defaults and picked in one write.
  await assertSucceeds(updateDoc(doc(as("carol"), "groups", GID), { "personOf.carol": "Cee", people: arrayUnion("Cee") }));
});

test("leaving or being removed frees the name; nobody else's link changes", async () => {
  await withBobAndCarolNamed();
  await assertFails(updateDoc(doc(as("carol"), "groups", GID),
    { members: arrayRemove("carol"), "memberNames.carol": deleteField(), "personOf.alice": deleteField() }));
  await assertSucceeds(updateDoc(doc(as("carol"), "groups", GID),
    { members: arrayRemove("carol"), "memberNames.carol": deleteField(), "personOf.carol": deleteField() }));
  await assertSucceeds(updateDoc(doc(as("bob"), "groups", GID), { "personOf.bob": "C" })); // C is free again
  await assertFails(updateDoc(doc(as("alice"), "groups", GID),
    { members: arrayRemove("bob"), "memberNames.bob": deleteField(), "personOf.alice": deleteField() }));
  await assertSucceeds(updateDoc(doc(as("alice"), "groups", GID),
    { members: arrayRemove("bob"), "memberNames.bob": deleteField(), "personOf.bob": deleteField() }));
  // Leaving without any link set (the field may not exist yet) still works.
  await env.withSecurityRulesDisabled((ctx) =>
    updateDoc(doc(ctx.firestore(), "groups", GID), { members: ["alice", "dan"], "memberNames.dan": "Dan", personOf: deleteField() }));
  await assertSucceeds(updateDoc(doc(as("dan"), "groups", GID),
    { members: arrayRemove("dan"), "memberNames.dan": deleteField(), "personOf.dan": deleteField() }));
});

// ---- approvals and confirmations

const approval = (sig = '["Alice",[["Bob",500]]]') => ({ sig, at: serverTimestamp() });

test("members approve bills only as themselves", async () => {
  await withBobAndCarol();
  const ref = (uid) => doc(as(uid), "groups", GID, "bills", "b1");
  await assertSucceeds(updateDoc(ref("alice"), { "approvals.alice": approval() }));
  await assertSucceeds(updateDoc(ref("bob"), { "approvals.bob": approval() }));
  await assertFails(updateDoc(ref("alice"), { "approvals.bob": approval() }));          // for someone else
  await assertFails(updateDoc(ref("alice"), { "approvals.bob": deleteField() }));       // or withdraw theirs
  await assertFails(updateDoc(ref("mallory"), { "approvals.mallory": approval() }));    // not a member
  await assertFails(updateDoc(ref("alice"), { "approvals.alice": { sig: "x", at: Timestamp.fromMillis(0) } })); // backdated
  await assertFails(updateDoc(ref("alice"), { "approvals.alice": { sig: "", at: serverTimestamp() } }));
  await assertFails(updateDoc(ref("alice"), { "approvals.alice": { ...approval(), extra: 1 } }));
  await assertFails(updateDoc(ref("alice"), { "approvals.alice": approval(), name: "Sneaky" })); // with an edit
  await assertSucceeds(updateDoc(ref("alice"), { "approvals.alice": deleteField() }));  // withdraw own
});

test("editing a bill can't add, change or wipe someone else's approval", async () => {
  await withBobAndCarol();
  await env.withSecurityRulesDisabled((ctx) => updateDoc(doc(ctx.firestore(), "groups", GID, "bills", "b1"),
    { approvals: { bob: { sig: "s", at: Timestamp.now() } } }));
  const ref = doc(as("alice"), "groups", GID, "bills", "b1");
  // The app writes every field except approvals, which stay as they were.
  const edit = bill("alice", { name: "Edited" });
  await assertSucceeds(setDoc(ref, edit, { mergeFields: Object.keys(edit) }));
  await assertFails(setDoc(ref, edit)); // a full overwrite would drop Bob's
  await assertFails(setDoc(ref, { ...edit, approvals: {} }, { mergeFields: [...Object.keys(edit), "approvals"] }));
  await assertFails(setDoc(doc(as("alice"), "groups", GID, "bills", "b9"),
    bill("alice", { approvals: { alice: { sig: "s", at: serverTimestamp() } } }))); // born approved
});

test("only the person paid confirms a payment", async () => {
  await withBobAndCarolNamed(); // alice is "A", carol is "C", bob hasn't picked a name
  const p = (uid) => doc(as(uid), "groups", GID, "payments", "p1");
  await assertSucceeds(setDoc(p("bob"), payment("bob", { from: "B", to: "A" })));
  const confirm = (uid) => ({ confirmed_by: uid, confirmed_at: serverTimestamp() });
  await assertFails(updateDoc(p("bob"), confirm("bob")));        // the payer can't
  await assertFails(updateDoc(p("carol"), confirm("carol")));    // nor a bystander
  await assertFails(updateDoc(p("carol"), confirm("alice")));    // nor for someone else
  await assertFails(updateDoc(p("alice"), { ...confirm("alice"), amount: 1 }));
  await assertSucceeds(updateDoc(p("alice"), confirm("alice")));
});

test("open payments can be taken back by whoever recorded them or either person in them", async () => {
  await withBobAndCarolNamed();
  const p = (uid, id) => doc(as(uid), "groups", GID, "payments", id);
  for (const id of ["x1", "x2", "x3"]) await assertSucceeds(setDoc(p("bob", id), payment("bob", { from: "B", to: "A" })));
  await assertFails(deleteDoc(p("carol", "x1")));     // not in it
  await assertSucceeds(deleteDoc(p("bob", "x1")));    // recorded it
  await assertSucceeds(deleteDoc(p("alice", "x2")));  // was paid (says it never arrived)
});
