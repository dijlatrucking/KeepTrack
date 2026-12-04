// Google sign-in, the main way into KeepTrack (like Dijla Ops).
//  - The owner or a carrier admin adds someone by their Gmail address. The first time that person taps
//    "Sign in with Google", their account is set up from that invite (role, carrier) automatically.
//  - A Google account nobody added can still join with an invite code, or request access.
import { auth, GoogleAuthProvider, signInWithPopup } from "./fb.js";
import { btn, friendlyError } from "./ui.js";

const provider = () => { const p = new GoogleAuthProvider(); p.setCustomParameters({ prompt: "select_account" }); return p; };
// closing the Google window isn't an error worth showing
const cancelled = (e) => e && ["auth/popup-closed-by-user", "auth/cancelled-popup-request", "auth/user-cancelled"].includes(e.code);

export const cleanEmail = (s) => String(s || "").trim().toLowerCase();
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Returns "" when signed in (or the Google window was closed), or the message to show.
export async function googleSignIn() {
  try { await signInWithPopup(auth, provider()); return ""; }
  catch (e) { return cancelled(e) ? "" : friendlyError(e); }
}

const G_ICON = '<svg viewBox="0 0 18 18" width="18" height="18" aria-hidden="true"><path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z"/><path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18z"/><path fill="#FBBC05" d="M3.97 10.72A5.4 5.4 0 0 1 3.68 9c0-.6.1-1.18.29-1.72V4.95H.96A9 9 0 0 0 0 9c0 1.45.35 2.83.96 4.05l3.01-2.33z"/><path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.59A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58z"/></svg>';

export function googleButton(onClick, label = "Sign in with Google") {
  const b = btn(label, onClick, "ghost", { type: "button" });
  b.classList.add("btn-google");
  b.insertAdjacentHTML("afterbegin", G_ICON);
  return b;
}
