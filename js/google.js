// Google sign-in. A Google account only opens KeepTrack once it's connected to an existing login:
// people sign in with their username and password once, then tap "Connect Google" at the bottom of
// the page. After that, "Sign in with Google" opens the same login with the same role and carrier.
// A Google account that isn't connected to anyone gets nothing: its empty Firebase login is removed
// right away, so strangers can't get in and the Users list stays clean.
import { auth, db, doc, getDoc, GoogleAuthProvider, signInWithPopup, linkWithPopup, unlink, signOut } from "./fb.js";
import { h, btn, toast, friendlyError } from "./ui.js";

const GOOGLE = "google.com";
const provider = () => { const p = new GoogleAuthProvider(); p.setCustomParameters({ prompt: "select_account" }); return p; };
// closing the Google window isn't an error worth showing
const cancelled = (e) => e && ["auth/popup-closed-by-user", "auth/cancelled-popup-request", "auth/user-cancelled"].includes(e.code);

export const googleOf = (user) => (user && user.providerData.find((p) => p.providerId === GOOGLE)) || null;
export const signedInWithGoogle = async (user) => {
  try { return (await user.getIdTokenResult()).signInProvider === GOOGLE; } catch (_) { return false; }
};

export const NOT_CONNECTED = "That Google account isn't connected to a KeepTrack login. Sign in with your username and password, then tap \"Connect Google\" at the bottom of the page. After that, the Google button works.";

// Returns "" when signed in, or the message to show. hold(true/false) keeps the sign-in screen up
// while a stray Google login is being removed.
export async function googleSignIn(hold) {
  hold(true);
  try {
    const cred = await signInWithPopup(auth, provider());
    const user = cred.user;
    const profile = await getDoc(doc(db, "users", user.uid));
    if (profile.exists()) return "";
    // A Google account nobody connected. Only Google logins are removed, never one with a password.
    if (user.providerData.every((p) => p.providerId === GOOGLE)) {
      try { await user.delete(); } catch (_) { await signOut(auth); }
    } else await signOut(auth);
    return NOT_CONNECTED;
  } catch (e) {
    return cancelled(e) ? "" : friendlyError(e);
  } finally {
    hold(false);
  }
}

// The "Google sign-in" bit in the footer: Connect Google, or the connected account with Disconnect.
export function googleLinkControl(user) {
  const box = h("span", { class: "google-link" });
  const draw = () => {
    const g = googleOf(user);
    const hasPassword = user.providerData.some((p) => p.providerId === "password");
    box.replaceChildren(g
      ? h("span", null, `Google: ${g.email || "connected"}`, hasPassword ? [" (", h("button", { type: "button", class: "btn-link footer-link", onClick: disconnect }, "disconnect"), ")"] : null)
      : h("button", { type: "button", class: "btn-link footer-link", onClick: connect }, "Connect Google"));
  };
  async function connect() {
    try {
      const r = await linkWithPopup(user, provider());
      user = r.user;
      toast("Google connected. Next time, tap Sign in with Google.", "ok");
    } catch (e) { if (!cancelled(e)) toast(friendlyError(e), "bad"); }
    draw();
  }
  async function disconnect() {
    try { user = await unlink(user, GOOGLE); toast("Google disconnected", "ok"); }
    catch (e) { toast(friendlyError(e), "bad"); }
    draw();
  }
  draw();
  return box;
}

const G_ICON = '<svg viewBox="0 0 18 18" width="18" height="18" aria-hidden="true"><path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z"/><path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18z"/><path fill="#FBBC05" d="M3.97 10.72A5.4 5.4 0 0 1 3.68 9c0-.6.1-1.18.29-1.72V4.95H.96A9 9 0 0 0 0 9c0 1.45.35 2.83.96 4.05l3.01-2.33z"/><path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.59A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58z"/></svg>';

export function googleButton(onClick) {
  const b = btn("Sign in with Google", onClick, "ghost", { type: "button" });
  b.classList.add("btn-google");
  b.insertAdjacentHTML("afterbegin", G_ICON);
  return b;
}
