import {
  isConfigured, auth, db, onAuthStateChanged, signOut,
  doc, getDoc, getDocs, setDoc, onSnapshot, writeBatch, serverTimestamp, collection, query, where
} from "./fb.js";
import { loginName } from "./login.js";
import { h, field, input, btn, friendlyError } from "./ui.js";
import { loadCarriers } from "./data.js";
import { googleSignIn, googleButton } from "./google.js";
import ownerViews, { sections as ownerSections } from "./views/owner.js";
import dispatcherViews, { sections as dispatcherSections } from "./views/dispatcher.js";
import carrierViews, { sections as carrierSections } from "./views/carrier.js";
import driverViews from "./views/driver.js";

// Each role's pages, and the menu sections they're grouped into (no sections: one menu item per page).
const ROLES = {
  owner: { label: "Owner", views: ownerViews, sections: ownerSections },
  dispatcher: { label: "Dispatcher", views: dispatcherViews, sections: dispatcherSections },
  carrierAdmin: { label: "Carrier admin", views: carrierViews, sections: carrierSections },
  driver: { label: "Driver", views: driverViews },
};

// Menu sections for a role. A page left out of every section still gets its own menu item.
function menuSections(role) {
  const byId = new Map(role.views.map((v) => [v.id, v]));
  const out = (role.sections || []).map((s) => ({ label: s.label, pages: s.pages.map((id) => byId.get(id)).filter(Boolean) })).filter((s) => s.pages.length);
  const used = new Set(out.flatMap((s) => s.pages));
  role.views.filter((v) => !used.has(v)).forEach((v) => out.push({ label: v.label, pages: [v] }));
  return out;
}

const root = document.getElementById("app");
let profileUnsub = null;
let viewSubs = [];
let shellCarrierUnsub = null;
let renderToken = 0;
let pendingAuthError = "";

const brand = () => h("img", { class: "brand-logo", src: "img/keeptrack-logo.svg", alt: "KeepTrack", width: "161", height: "28" });

function clearView() {
  viewSubs.forEach((u) => { try { u(); } catch (_) {} });
  viewSubs = [];
}

// ---------- Auth screens ----------

// Signed out: Sign in with Google is the only way in (like Dijla Ops).
function renderAuth() {
  clearView();
  const err = h("p", { class: "form-error", role: "alert" }, pendingAuthError);
  pendingAuthError = "";
  // The button stays tappable: if the Google window gets lost or closed, tapping again opens a new one
  // (Firebase drops the old attempt).
  const google = googleButton(async () => {
    err.textContent = "";
    const msg = await googleSignIn();
    if (msg) err.textContent = msg;
  });
  root.replaceChildren(publicPage(
    h("div", { class: "auth-card" },
      h("h1", null, "Sign in"),
      h("p", { class: "muted" }, "Loads, paperwork and pay, all in one place."),
      google,
      h("p", { class: "muted small" }, "Use the Gmail address your carrier or dispatch added. New here? Sign in with Google, then use your invite code or request access."),
      err)));
}

// Signed in with Google but not on KeepTrack yet. If someone added this Gmail address, the account is
// set up from that invite right away. Otherwise: join with an invite code, or request access.
let joinFor = "";
async function renderJoin(user) {
  if (joinFor === user.uid) return; // already on it (the profile check can report "no profile" twice)
  joinFor = user.uid;
  clearView();
  const email = String(user.email || "").toLowerCase();
  {
    root.replaceChildren(publicPage(h("div", { class: "auth-card" }, h("h1", null, "Setting up your account…"), h("p", { class: "muted" }, `Signed in as ${email}.`))));
    try {
      const inv = email && user.emailVerified ? await getDocs(query(collection(db, "invites"), where("email", "==", email), where("used", "==", false))) : null;
      if (inv && !inv.empty) {
        const d = inv.docs[0];
        await claimInvite(user, d.id, d.data(), {});
        return; // the profile appears and the app opens by itself
      }
    } catch (x) { pendingAuthError = friendlyError(x); }
  }
  joinScreen(user, "code");
}

// Make the profile from an invite (role, carrier, and for dispatchers their carriers) and mark it used.
async function claimInvite(user, code, i, typed) {
  const batch = writeBatch(db);
  const profile = {
    name: String(typed.name || i.name || user.displayName || "").trim(), email: String(user.email || "").toLowerCase(),
    phone: String(typed.phone || i.phone || "").trim(), role: i.role, carrierId: i.carrierId ?? null, invite: code, createdAt: serverTimestamp(),
  };
  if (i.role === "dispatcher" && ("allCarriers" in i || "assignedCarriers" in i)) Object.assign(profile, { allCarriers: !!i.allCarriers, assignedCarriers: i.assignedCarriers || [] });
  batch.set(doc(db, "users", user.uid), profile);
  batch.update(doc(db, "invites", code), { used: true, usedBy: user.uid, usedAt: serverTimestamp() });
  await batch.commit();
}

function joinScreen(user, mode) {
  clearView();
  const email = String(user.email || "").toLowerCase();
  const err = h("p", { class: "form-error", role: "alert" }, pendingAuthError);
  pendingAuthError = "";
  const busy = (form, on) => form.querySelectorAll("button").forEach((b) => (b.disabled = on));

  const join = h("form", { class: "stack", onSubmit: async (e) => {
    e.preventDefault();
    busy(join, true); err.textContent = "";
    const code = join.code.value.trim().toUpperCase();
    try {
      const inv = await getDoc(doc(db, "invites", code));
      if (!inv.exists() || inv.data().used) throw new Error("That invite code isn't valid or was already used.");
      const i = inv.data();
      if (i.email && i.email !== email) throw new Error(`That invite is for ${i.email}. Sign in with that Google account instead.`);
      await claimInvite(user, code, i, { name: join.name.value, phone: join.phone.value });
    } catch (x) { err.textContent = friendlyError(x); busy(join, false); }
  } },
    field("Invite code", input("code", { required: true, autocomplete: "off", placeholder: "From your dispatcher or carrier", style: "text-transform:uppercase" })),
    field("Full name", input("name", { required: true, autocomplete: "name", value: user.displayName || "" })),
    field("Phone", input("phone", { type: "tel", autocomplete: "tel" })),
    btn("Join", null, "primary", { type: "submit" }));

  // No invite: ask the owner for access and wait as "pending".
  const roleSel = h("select", { name: "requestedRole", class: "input" },
    h("option", { value: "carrierAdmin" }, "A carrier (I own or run trucks)"),
    h("option", { value: "dispatcher" }, "A dispatcher (joining the team)"));
  const companyBox = h("div", { class: "stack" },
    field("Company name", input("company", { autocomplete: "organization", required: true })),
    h("div", { class: "form-grid" }, field("MC #", input("mc", { inputmode: "numeric" })), field("DOT #", input("dot", { inputmode: "numeric" }))));
  roleSel.addEventListener("change", () => {
    const carrier = roleSel.value === "carrierAdmin";
    companyBox.hidden = !carrier;
    companyBox.querySelector("[name=company]").required = carrier;
  });
  const request = h("form", { class: "stack", onSubmit: async (e) => {
    e.preventDefault();
    busy(request, true); err.textContent = "";
    const carrier = roleSel.value === "carrierAdmin";
    try {
      await setDoc(doc(db, "users", user.uid), {
        name: request.name.value.trim(), email, phone: request.phone.value.trim(),
        role: "pending", requestedRole: roleSel.value,
        company: carrier ? request.company.value.trim() : "", mc: carrier ? request.mc.value.trim() : "", dot: carrier ? request.dot.value.trim() : "",
        note: request.note.value.trim(), createdAt: serverTimestamp(),
      });
    } catch (x) { err.textContent = friendlyError(x); busy(request, false); }
  } },
    field("I'm signing up as", roleSel),
    companyBox,
    field("Full name", input("name", { required: true, autocomplete: "name", value: user.displayName || "" })),
    field("Phone", input("phone", { type: "tel", autocomplete: "tel", required: true })),
    field("Anything we should know? (optional)", h("textarea", { name: "note", class: "input", rows: "2", placeholder: "Number of trucks, lanes you run, how you heard about us…" })),
    btn("Request access", null, "primary", { type: "submit" }),
    h("p", { class: "muted small" }, "Drivers: ask your carrier to add your Gmail address."));

  const tab = (id, label) => h("button", { type: "button", role: "tab", class: "tab" + (mode === id ? " on" : ""), "aria-selected": String(mode === id), onClick: () => joinScreen(user, id) }, label);
  root.replaceChildren(publicPage(
    h("div", { class: "auth-card" },
      h("h1", null, "Almost in"),
      h("p", { class: "muted" }, `${email} isn't on KeepTrack yet. If your carrier or dispatch added you, check it's the same Gmail address. Otherwise:`),
      h("div", { class: "tabs", role: "tablist" }, tab("code", "Invite code"), tab("request", "Request access")),
      mode === "code" ? join : request,
      err,
      btn("Use a different Google account", () => { joinFor = ""; signOut(auth); }, "link"))));
}

function renderPending(user, profile) {
  clearView();
  root.replaceChildren(publicPage(h("div", { class: "auth-card" },
    h("h1", null, "Request received"),
    h("p", null, `Thanks${profile.name ? ", " + profile.name.split(" ")[0] : ""}. Your ${profile.requestedRole === "dispatcher" ? "dispatcher" : "carrier"} account is waiting for approval.`),
    h("p", { class: "muted" }, "Keep this page open or sign back in later. It opens up automatically the moment you're approved."),
    btn("Sign out", () => signOut(auth)))));
}

// Public pages (sign in, waiting, setup) share a plain site header and footer.
function publicPage(...body) {
  return h("div", { class: "site" },
    h("header", { class: "site-header" }, h("div", { class: "site-header-inner" }, h("span", { class: "brand-link" }, brand()))),
    h("main", { class: "site-main auth" }, ...body),
    h("footer", { class: "site-footer" }, h("div", { class: "site-footer-inner" },
      h("span", null, `© ${new Date().getFullYear()} KeepTrack · A Spartan Groups LLC service`))));
}

function renderSetupNeeded() {
  root.replaceChildren(publicPage(h("div", { class: "auth-card" },
    h("h1", null, "Almost there"),
    h("p", null, "Paste your Firebase web config into js/firebase-config.js, then reload. See the README for the full setup steps."))));
}

function renderNoProfile(user) {
  clearView();
  root.replaceChildren(publicPage(h("div", { class: "auth-card" },
    h("h1", null, "Setting up your account…"),
    h("p", { class: "muted" }, `Signed in as ${loginName(user)}. If this screen doesn't change, your account doesn't have access yet. Ask whoever added you.`),
    btn("Sign out", () => signOut(auth)))));
}

// ---------- App shell ----------

async function renderShell(user, profile) {
  clearView();
  joinFor = "";
  if (profile.role === "pending") return renderPending(user, profile);
  const role = ROLES[profile.role];
  if (!role) return renderNoProfile(user);

  // Only the newest render may draw: if the profile changes again while carriers are loading,
  // the older render stops here instead of overwriting the newer screen.
  const token = ++renderToken;
  let carriers = [];
  try { carriers = await loadCarriers(profile); } catch (e) { console.error(e); }
  if (token !== renderToken) return;
  const carrierNames = new Map(carriers.map((c) => [c.id, c.name]));
  // Keep carrier records live (settings, names) without redrawing the whole page.
  const carrierListeners = new Set();
  if (shellCarrierUnsub) shellCarrierUnsub();
  // A carrier the screen didn't have yet (assigned a moment ago, or a slow first load) redraws the page.
  let rebuild = null;
  const applyCarrier = (id, data) => {
    const c = carriers.find((x) => x.id === id);
    if (c) Object.assign(c, data);
    else {
      carriers.push({ id, ...data });
      if (!rebuild) rebuild = setTimeout(() => { if (token === renderToken) renderShell(user, profile); }, 300);
    }
    carrierNames.set(id, data.name);
  };
  const notify = () => carrierListeners.forEach((fn) => { try { fn(); } catch (e) { console.error(e); } });
  if (profile.role === "owner" || (profile.role === "dispatcher" && profile.allCarriers)) {
    shellCarrierUnsub = onSnapshot(collection(db, "carriers"), (snap) => { snap.docs.forEach((d) => applyCarrier(d.id, d.data())); notify(); }, () => {});
  } else {
    // listen to every carrier this profile is entitled to, not just the ones that loaded
    const ids = profile.role === "dispatcher" ? profile.assignedCarriers || [] : profile.carrierId ? [profile.carrierId] : [];
    const uns = ids.map((id) => onSnapshot(doc(db, "carriers", id), (d) => { if (d.exists()) { applyCarrier(d.id, d.data()); notify(); } }, () => {}));
    shellCarrierUnsub = () => uns.forEach((u) => u());
  }

  const views = role.views;
  const sections = menuSections(role);
  const current = () => views.find((v) => "#" + v.id === location.hash) || sections[0].pages[0];
  const content = h("main", { class: "content", id: "content", tabindex: "-1" });
  const nav = h("nav", { class: "site-nav", id: "site-nav", "aria-label": "Main" });
  const title = h("h1", null);

  const ctx = {
    uid: user.uid, profile, carriers,
    global: profile.role === "owner" || (profile.role === "dispatcher" && !!profile.allCarriers),
    carrierName: (id) => carrierNames.get(id) || (id ? "Carrier" : "—"),
    sub: (u) => viewSubs.push(u),
    reload: () => renderShell(user, profile),
    // Pages that do money math listen here so a carrier's new factoring % or fee shows up right away.
    onCarriers: (fn) => { carrierListeners.add(fn); viewSubs.push(() => carrierListeners.delete(fn)); },
  };

  const show = () => {
    clearView();
    const v = current();
    const sec = sections.find((s) => s.pages.includes(v));
    nav.replaceChildren(...sections.map((s) => h("a", {
      href: "#" + s.pages[0].id, class: "nav-link" + (s === sec ? " on" : ""), "aria-current": s === sec ? "page" : null,
      "data-pages": s.pages.map((x) => x.label).join("|"),
    }, s.label)));
    // a section with several pages: its name as the title, its pages as tabs
    const tabbed = sec.pages.length > 1;
    title.textContent = tabbed ? sec.label : v.label;
    const tabs = tabbed ? h("nav", { class: "page-tabs", "aria-label": sec.label + " pages" },
      sec.pages.map((x) => h("a", { href: "#" + x.id, class: "page-tab" + (x === v ? " on" : ""), "aria-current": x === v ? "page" : null }, x.label))) : null;
    const body = h("div", { class: "view" });
    content.replaceChildren(
      h("header", { class: "page-head" },
        h("div", null,
          h("div", { class: "eyebrow" }, [role.label, profile.role === "carrierAdmin" || profile.role === "driver" ? ctx.carrierName(profile.carrierId) : null].filter(Boolean).join(" · ")),
          title),
        tabs),
      body);
    // on a phone, keep the open tab in view
    if (tabs) { const on = tabs.querySelector(".on"); if (on) tabs.scrollLeft = Math.max(0, on.offsetLeft - 16); }
    try { v.render(ctx, body); } catch (e) { console.error(e); body.append(h("p", { class: "form-error" }, "This page hit an error: " + e.message)); }
  };
  window.onhashchange = show;

  // Traditional website layout: header with logo + menu links, page content, footer.
  const menuBtn = h("button", { type: "button", class: "menu-btn", "aria-expanded": "false", "aria-controls": "site-nav" }, "Menu");
  const header = h("header", { class: "site-header" },
    h("div", { class: "site-header-inner" },
      h("a", { href: "#", class: "brand-link", "aria-label": "KeepTrack home" }, brand()),
      menuBtn,
      nav,
      h("div", { class: "who" },
        h("span", { class: "who-name" }, profile.name || loginName(user, profile)),
        h("span", { class: "who-role" }, role.label),
        btn("Sign out", () => signOut(auth), "link"))));
  menuBtn.addEventListener("click", () => {
    const open = header.classList.toggle("open");
    menuBtn.setAttribute("aria-expanded", String(open));
  });
  nav.addEventListener("click", (e) => {
    if (e.target.closest("a")) { header.classList.remove("open"); menuBtn.setAttribute("aria-expanded", "false"); }
  });
  root.replaceChildren(
    h("div", { class: "site" },
      header,
      h("div", { class: "site-main" }, content),
      h("footer", { class: "site-footer" },
        h("div", { class: "site-footer-inner" },
          h("span", null, `© ${new Date().getFullYear()} KeepTrack · A Spartan Groups LLC service`),
          h("span", null, `Signed in as ${loginName(user, profile)}`)))));
  show();
}

// ---------- Boot ----------

if (!isConfigured) {
  renderSetupNeeded();
} else {
  onAuthStateChanged(auth, (user) => {
    if (profileUnsub) { profileUnsub(); profileUnsub = null; }
    if (!user) { joinFor = ""; return renderAuth(); }
    renderNoProfile(user);
    let lastKey = "";
    // Wait for the server-confirmed profile: right after sign-up the local copy exists a moment
    // before the server has it, and queries sent in that gap would be refused.
    profileUnsub = onSnapshot(doc(db, "users", user.uid), { includeMetadataChanges: true }, (snap) => {
      if (snap.metadata.hasPendingWrites) return;
      if (!snap.exists()) { lastKey = ""; return renderJoin(user); }
      const p = snap.data();
      // Re-render the shell only when access-relevant fields change (a driver's truck decides which papers they can read).
      const key = JSON.stringify([p.role, p.carrierId, p.allCarriers, p.assignedCarriers, p.name, p.truckId || null]);
      if (key === lastKey) return;
      lastKey = key;
      renderShell(user, p);
    }, (e) => { console.error(e); renderNoProfile(user); });
  });
}
