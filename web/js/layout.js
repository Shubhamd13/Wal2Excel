// Tabs, the phone layout (bill list and open bill as two screens), and installing as an app.

import { $, h, pref, state, toast } from "./core.js";
import { flushSave } from "./bill-view.js";
import { renderBalances } from "./balances.js";

let enterTimer;
export function showView(view) {
  const was = state.view;
  state.view = view;
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.view === view));
  $(".tabs").dataset.active = view; // slides the phone tab bar's indicator
  $("#view-bills").hidden = view !== "bills";
  $("#view-balances").hidden = view !== "balances";
  if (view === "balances") {
    flushSave();
    // Cards rise in when you arrive, but not on every live update afterwards.
    const el = $("#balances");
    if (was !== "balances") {
      el.dataset.enter = "";
      clearTimeout(enterTimer);
      enterTimer = setTimeout(() => delete el.dataset.enter, 900);
    }
    renderBalances();
  }
}

// --------------------------------------------------------------------------- phone layout

// On a phone the bill list and the open bill are two screens: tapping a bill slides it in, and
// "‹ Bills" (or the Android back button) goes back to the list. On wider screens both show.
export const phone = matchMedia("(max-width: 800px)");

export function showDetail(on) {
  const view = $("#view-bills");
  const was = view.classList.contains("detail");
  view.classList.toggle("detail", on && !!state.bill);
  if (phone.matches && was !== view.classList.contains("detail")) window.scrollTo(0, 0);
}

export function enterDetail() {
  if (!state.bill) return;
  // A history entry per opened bill, so the system back gesture returns to the list.
  if (phone.matches && !$("#view-bills").classList.contains("detail")) history.pushState({ detail: true }, "", location.hash);
  showDetail(true);
}

export function leaveDetail() {
  flushSave();
  if (history.state?.detail) history.back(); // popstate below hides the bill
  else showDetail(false);
}

addEventListener("popstate", (e) => { if (!e.state?.detail) showDetail(false); });

// --------------------------------------------------------------------------- install as an app

export const INSTALL_PREF = "cartsplit.installHintDismissed";
export const isStandalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
export const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
let installEvent = null; // Chrome / Edge / Android: the browser's own install prompt, saved for our button

export function renderInstall() {
  const can = !isStandalone() && (installEvent || isIOS);
  $("#hh-install").hidden = !can;
  const banner = !!can && phone.matches && !pref.get(INSTALL_PREF);
  $("#install-banner").hidden = !banner;
  if (!banner) return;
  $("#install-go").hidden = !installEvent;
  $("#install-text").replaceChildren(...(installEvent
    ? ["Install CartSplit on your home screen for one-tap access."]
    : ["Add CartSplit to your home screen: tap ", h("b", {}, "Share"), " then ", h("b", {}, "Add to Home Screen"), "."]));
}

export async function install() {
  if (installEvent) {
    const e = installEvent;
    installEvent = null;
    e.prompt();
    await e.userChoice.catch(() => null);
  } else if (isIOS) {
    toast("In Safari, tap the Share button, then “Add to Home Screen”.");
  }
  renderInstall();
}

addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installEvent = e; renderInstall(); });
addEventListener("appinstalled", () => { installEvent = null; pref.set(INSTALL_PREF, "1"); renderInstall(); });

/** Tabs, back button and install prompts. */
export function wireLayout() {
  document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => showView(t.dataset.view)));
  $("#btn-back").addEventListener("click", leaveDetail);
  $("#hh-install").addEventListener("click", install);
  $("#install-go").addEventListener("click", install);
  $("#install-dismiss").addEventListener("click", () => { pref.set(INSTALL_PREF, "1"); renderInstall(); });
  phone.addEventListener("change", renderInstall);
  renderInstall();
}
