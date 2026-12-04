// CartSplit data layer: Firebase Auth (Google sign-in) + Firestore.
// On localhost it talks to the Firebase emulators (project "demo-cartsplit"), so nothing touches
// the real project during development. Add ?prod to a localhost URL to use the real project.

const V = "13.2.0";
const { initializeApp } = await import(`https://www.gstatic.com/firebasejs/${V}/firebase-app.js`);
const {
  getAuth, connectAuthEmulator, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, signOut: fbSignOut,
} = await import(`https://www.gstatic.com/firebasejs/${V}/firebase-auth.js`);
const {
  initializeFirestore, connectFirestoreEmulator, persistentLocalCache, persistentMultipleTabManager, memoryLocalCache,
  collection, doc, query, where, onSnapshot, getDoc, getDocs, setDoc, updateDoc, deleteDoc,
  arrayUnion, arrayRemove, serverTimestamp, Timestamp, deleteField, writeBatch,
} = await import(`https://www.gstatic.com/firebasejs/${V}/firebase-firestore.js`);

const LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname) && !new URLSearchParams(location.search).has("prod");
export const USING_EMULATOR = LOCAL;

async function loadConfig() {
  if (LOCAL) return { apiKey: "demo-key", authDomain: "demo-cartsplit.firebaseapp.com", projectId: "demo-cartsplit" };
  // Firebase Hosting serves the project's web config here, so it never needs to be committed.
  const res = await fetch("/__/firebase/init.json");
  if (!res.ok) throw new Error("Could not load Firebase config (/__/firebase/init.json). Is this served by Firebase Hosting?");
  return res.json();
}

const app = initializeApp(await loadConfig());
const auth = getAuth(app);
const db = initializeFirestore(app, {
  ignoreUndefinedProperties: true,
  // Offline cache shared by all tabs: instant loads, and edits made offline sync later. Not on the
  // local emulator: it wipes its data on every restart, and a saved cache would keep showing
  // households that no longer exist there and replay old writes into the fresh emulator.
  localCache: LOCAL ? memoryLocalCache() : persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
});
if (LOCAL) {
  connectAuthEmulator(auth, `http://${location.hostname}:9099`, { disableWarnings: true });
  connectFirestoreEmulator(db, location.hostname, 8080);
}

// --------------------------------------------------------------------------- auth

export const onAuth = (cb) => onAuthStateChanged(auth, cb);
// Popup first (keeps the page and any invite link in place). Where popups can't open, such as some
// home-screen apps on iPhone, fall back to a full-page redirect; onAuth picks up the result.
export async function signIn() {
  const provider = new GoogleAuthProvider();
  try {
    return await signInWithPopup(auth, provider);
  } catch (e) {
    if (e.code === "auth/popup-blocked" || e.code === "auth/operation-not-supported-in-this-environment") {
      return signInWithRedirect(auth, provider);
    }
    throw e;
  }
}
/** Rejects if a sign-in redirect came back with an error (resolves null when there was none). */
export const redirectResult = () => getRedirectResult(auth);
export const signOut = () => fbSignOut(auth);
export const currentUser = () => auth.currentUser;
const me = () => {
  const u = auth.currentUser;
  if (!u) throw new Error("Not signed in");
  return u;
};
export const displayName = (u = auth.currentUser) =>
  (u?.displayName || u?.email?.split("@")[0] || "Me").trim().split(/\s+/)[0];

// --------------------------------------------------------------------------- groups (households)

const groupsCol = collection(db, "groups");
const groupRef = (gid) => doc(db, "groups", gid);
const billsCol = (gid) => collection(db, "groups", gid, "bills");

/**
 * Calls cb([{id, ...group}]) with every household the user belongs to, live. Returns unsubscribe.
 * A household this tab just created is held back until the server has it: until then the
 * security rules can't see it, and listening to its bills would be refused.
 */
export function watchGroups(cb, onError) {
  const q = query(groupsCol, where("members", "array-contains", me().uid));
  const confirmed = new Set();
  return onSnapshot(q, { includeMetadataChanges: true }, (snap) => {
    const groups = [];
    for (const d of snap.docs) {
      if (!d.metadata.hasPendingWrites) confirmed.add(d.id);
      if (confirmed.has(d.id)) groups.push({ id: d.id, ...d.data() });
    }
    cb(groups, { fromCache: snap.metadata.fromCache });
  }, onError);
}

export async function createGroup(name, people = []) {
  const u = me();
  const ref = doc(groupsCol);
  await setDoc(ref, {
    name: name.trim().slice(0, 80) || "Household",
    members: [u.uid],
    memberNames: { [u.uid]: displayName(u) },
    people: [...new Set(people.filter(Boolean))].slice(0, 50),
    createdBy: u.uid,
    createdAt: serverTimestamp(),
  });
  return ref.id;
}

export const updateGroup = (gid, fields) => updateDoc(groupRef(gid), fields);
export const addPeopleToGroup = (gid, names) => updateDoc(groupRef(gid), { people: arrayUnion(...names) });

const randomCode = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_"); // 24 url-safe chars
};

const invitesCol = (gid) => collection(db, "groups", gid, "invites");

/**
 * Creates an invite valid for 7 days and returns the join link. The household name and the
 * inviter's first name are stored on the invite so the link can show them before joining.
 */
export async function createInvite(gid, groupName) {
  const code = randomCode();
  await setDoc(doc(invitesCol(gid), code), {
    createdBy: me().uid,
    createdAt: serverTimestamp(),
    expiresAt: Timestamp.fromMillis(Date.now() + 7 * 24 * 3600 * 1000),
    groupName: String(groupName || "").slice(0, 80),
    inviterName: displayName().slice(0, 80),
  });
  return `${location.origin}${location.pathname}#join=${gid}.${code}`;
}

/**
 * What an invite link is for, readable before signing in or joining:
 * {groupName, inviterName, expired}, or null if the link is wrong or was cancelled.
 */
export async function getInvite(gid, code) {
  const snap = await getDoc(doc(invitesCol(gid), code));
  if (!snap.exists()) return null;
  const d = snap.data();
  return {
    groupName: d.groupName || null,
    inviterName: d.inviterName || null,
    expired: !d.expiresAt || d.expiresAt.toMillis() <= Date.now(),
  };
}

export function parseJoinHash(hash = location.hash) {
  const m = hash.match(/^#join=([A-Za-z0-9]+)\.([A-Za-z0-9_-]{20,})$/);
  return m ? { gid: m[1], code: m[2] } : null;
}

/** Joins a household with an invite code. Security rules check the code; we can't read the group before joining. */
export async function joinGroup(gid, code) {
  const u = me();
  await updateDoc(groupRef(gid), {
    members: arrayUnion(u.uid),
    [`memberNames.${u.uid}`]: displayName(u),
    joinCode: code,
  });
}

/** Leaves a household. An owner leaving others behind passes ownership to `newOwner`. */
export async function leaveGroup(gid, newOwner = null) {
  const u = me();
  await updateDoc(groupRef(gid), {
    members: arrayRemove(u.uid),
    [`memberNames.${u.uid}`]: deleteField(),
    [`personOf.${u.uid}`]: deleteField(), // frees their name on bills for someone else
    ...(newOwner ? { createdBy: newOwner } : {}),
  });
}

/**
 * Owner only: removes a member, then cancels every pending invite so an old link can't bring
 * them straight back. Their name stays on existing bills.
 */
export async function removeMember(gid, uid) {
  await updateDoc(groupRef(gid), {
    members: arrayRemove(uid), [`memberNames.${uid}`]: deleteField(), [`personOf.${uid}`]: deleteField(),
  });
  const invites = await getDocs(invitesCol(gid));
  for (let i = 0; i < invites.docs.length; i += 400) {
    const batch = writeBatch(db);
    for (const d of invites.docs.slice(i, i + 400)) batch.delete(d.ref);
    await batch.commit();
  }
}

// --------------------------------------------------------------------------- bills

const META = ["rev", "updated_at", "updated_by", "approvals"];

/**
 * Calls cb(bills, meta) with every bill in the household, live. Each bill is a plain object
 * (id + bill fields); meta.revs maps bill id -> the rev string of its last write, so the UI can
 * tell its own echoes from someone else's edits. meta.approvals maps bill id -> {uid: {sig, at}}:
 * approvals are kept apart from the bill so editing it never writes them.
 */
export function watchBills(gid, cb, onError) {
  return onSnapshot(billsCol(gid), (snap) => {
    const bills = [], revs = {}, updatedBy = {}, approvals = {};
    for (const d of snap.docs) {
      const data = d.data();
      revs[d.id] = data.rev || null;
      updatedBy[d.id] = data.updated_by || null;
      approvals[d.id] = data.approvals || {};
      for (const k of META) delete data[k];
      bills.push({ ...data, id: d.id });
    }
    cb(bills, { revs, updatedBy, approvals, fromCache: snap.metadata.fromCache });
  }, onError);
}

/**
 * Writes the whole bill. Every field is replaced except `approvals`, which only each member
 * writes for themselves (approveBill). `rev` tags the write so its echo can be recognised.
 */
export function saveBill(gid, bill, rev) {
  const { id, approvals: _, ...rest } = bill;
  const data = { ...rest, rev, updated_by: me().uid, updated_at: serverTimestamp() };
  for (const k of Object.keys(data)) if (data[k] === undefined) delete data[k];
  return setDoc(doc(billsCol(gid), id), data, { mergeFields: Object.keys(data) });
}

/** Approves the split `sig` (see approval.js billSig) as the signed-in member. */
export const approveBill = (gid, id, sig) =>
  updateDoc(doc(billsCol(gid), id), { [`approvals.${me().uid}`]: { sig, at: serverTimestamp() } });

export const withdrawApproval = (gid, id) =>
  updateDoc(doc(billsCol(gid), id), { [`approvals.${me().uid}`]: deleteField() });

export const deleteBill = (gid, id) => deleteDoc(doc(billsCol(gid), id));

// --------------------------------------------------------------------------- "this name is me"

/**
 * Links the signed-in user to one of the household's people names (null unlinks). The rules
 * refuse a name another member already has. `addToPeople` also adds a new name to the defaults.
 */
export const setMyPerson = (gid, name, { addToPeople = false } = {}) => {
  const n = name ? String(name).trim().slice(0, 80) : "";
  return updateDoc(groupRef(gid), {
    [`personOf.${me().uid}`]: n || deleteField(),
    ...(addToPeople && n ? { people: arrayUnion(n) } : {}),
  });
};

// --------------------------------------------------------------------------- payments

const paymentsCol = (gid) => collection(db, "groups", gid, "payments");

/** Calls cb([{id, from, to, amount, date, note, settled, created_by, confirmed_by?}]) live. */
export function watchPayments(gid, cb, onError) {
  return onSnapshot(paymentsCol(gid), (snap) => {
    cb(snap.docs.map((d) => ({ ...d.data(), id: d.id })));
  }, onError);
}

/** Records that `from` paid `to` `amount` dollars on `date` (YYYY-MM-DD). */
export function addPayment(gid, { from, to, amount, date, note = "" }) {
  return setDoc(doc(paymentsCol(gid)), {
    from: String(from).slice(0, 80),
    to: String(to).slice(0, 80),
    amount: Math.round(Number(amount) * 100) / 100,
    date,
    note: String(note || "").trim().slice(0, 200),
    settled: false,
    created_by: me().uid,
    created_at: serverTimestamp(),
  });
}

export const deletePayment = (gid, id) => deleteDoc(doc(paymentsCol(gid), id));

/** The person paid confirms the money arrived; only then does it count in Balances. */
export const confirmPayment = (gid, id) =>
  updateDoc(doc(paymentsCol(gid), id), { confirmed_by: me().uid, confirmed_at: serverTimestamp() });

/**
 * Marks bills and payments settled together (everyone is square). `rev` tags the bill writes so
 * this tab recognises their echoes.
 */
export async function settleAll(gid, billIds, paymentIds, rev) {
  const writes = [
    ...billIds.map((id) => [doc(billsCol(gid), id), { settled: true, rev, updated_by: me().uid, updated_at: serverTimestamp() }]),
    ...paymentIds.map((id) => [doc(paymentsCol(gid), id), { settled: true }]),
  ];
  for (let i = 0; i < writes.length; i += 400) {
    const batch = writeBatch(db);
    for (const [ref, fields] of writes.slice(i, i + 400)) batch.update(ref, fields);
    await batch.commit();
  }
}

/** Writes many bills at once (store.json import). Batches are capped at 500 writes. */
export async function saveBills(gid, bills, rev) {
  for (let i = 0; i < bills.length; i += 400) {
    const batch = writeBatch(db);
    for (const bill of bills.slice(i, i + 400)) {
      const { id, ...data } = bill;
      batch.set(doc(billsCol(gid), id), { ...data, rev, updated_by: me().uid, updated_at: serverTimestamp() });
    }
    await batch.commit();
  }
}
