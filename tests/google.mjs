// Google sign-in test. Drives the real app in headless Chromium against the local emulators, using the
// Auth emulator's stand-in Google window.
// Run:  npx firebase emulators:exec --only firestore,auth --project demo-keeptrack "node google.mjs"
//  1. A Google account nobody connected is turned away, and its empty login is removed.
//  2. A driver signs in with username + password and connects Google from the footer.
//  3. That driver signs in with Google and lands in their own driver screen, with no
//     "pick your own password" prompt (they never typed the one they were given).
import { chromium } from "playwright";
import { initializeTestEnvironment } from "@firebase/rules-unit-testing";
import { doc, setDoc } from "firebase/firestore";
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SITE = fileURLToPath(new URL("./.site-google", import.meta.url));
const OUT = fileURLToPath(new URL("./out", import.meta.url));
const PROJECT = "demo-keeptrack";
const PORT = 5057;
const BASE = `http://localhost:${PORT}/index.html`;
const AUTH = "http://127.0.0.1:9099";

rmSync(SITE, { recursive: true, force: true });
mkdirSync(SITE, { recursive: true });
mkdirSync(OUT, { recursive: true });
for (const p of ["index.html", "manifest.webmanifest", "css", "js", "img"]) cpSync(ROOT + p, SITE + "/" + p, { recursive: true });
const cfgPath = SITE + "/js/firebase-config.js";
writeFileSync(cfgPath, readFileSync(cfgPath, "utf8").replace(/projectId: "[^"]+"/, `projectId: "${PROJECT}"`));
const fbPath = SITE + "/js/fb.js";
writeFileSync(fbPath, readFileSync(fbPath, "utf8") + `
import { connectAuthEmulator as __cae } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { connectFirestoreEmulator as __cfe } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
__cae(auth, "${AUTH}", { disableWarnings: true });
__cfe(db, "127.0.0.1", 8080);
`);
const server = spawn("python3", ["-m", "http.server", String(PORT), "--directory", SITE], { stdio: "ignore" });
await new Promise((r) => setTimeout(r, 1000));

const env = await initializeTestEnvironment({
  projectId: PROJECT,
  firestore: { rules: readFileSync(ROOT + "firestore.rules", "utf8"), host: "127.0.0.1", port: 8080 },
});
await env.clearFirestore();
await fetch(`${AUTH}/emulator/v1/projects/${PROJECT}/accounts`, { method: "DELETE" });
const seed = (fn) => env.withSecurityRulesDisabled((c) => fn(c.firestore()));
const authUser = async (email, password) => (await (await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake`, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }),
})).json()).localId;
const allLogins = async () => (await (await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:query`, {
  method: "POST", headers: { "content-type": "application/json", Authorization: "Bearer owner" }, body: "{}",
})).json()).userInfo || [];

await seed((db) => setDoc(doc(db, "carriers", "c1"), { name: "Acme Freight", feePercent: 10 }));
const driverUid = await authUser("drew.smith@keeptrack-6426e.firebaseapp.com", "diesel-4821-ridge");
await seed((db) => setDoc(doc(db, "users", driverUid), { role: "driver", name: "Drew Smith", username: "drew.smith", carrierId: "c1", tempPassword: true }));

const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
const problems = [];
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? "PASS" : "FAIL"}  ${what}`); if (!ok) failed++; };

// The Auth emulator's Google window: "Add new account", fill in an email, sign in (or pick an existing one).
async function googleWindow(page, clickOpen, email) {
  const [pop] = await Promise.all([page.waitForEvent("popup"), clickOpen()]);
  await pop.waitForLoadState();
  const existing = pop.getByText(email, { exact: false });
  if (await existing.count()) await existing.first().click();
  else {
    await pop.getByText("Add new account").click();
    await pop.locator("#email-input").fill(email);
    await pop.locator("#display-name-input").fill(email.split("@")[0]);
    await pop.locator("#sign-in").click();
  }
}

async function fresh() {
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  p.setDefaultTimeout(15000);
  p.on("pageerror", (e) => problems.push("page error: " + e.message));
  p.on("requestfailed", (r) => console.log("  request failed: " + r.url().slice(0, 200)));
  await p.goto(BASE);
  return p;
}

try {
  // 1. A stranger's Google account
  let p = await fresh();
  await googleWindow(p, () => p.getByRole("button", { name: "Sign in with Google" }).click(), "stranger@gmail.com");
  await p.locator(".form-error", { hasText: "isn't connected to a KeepTrack login" }).waitFor();
  check(true, "unconnected Google account is turned away with an explanation");
  const strays = (await allLogins()).filter((u) => (u.providerUserInfo || []).some((x) => x.providerId === "google.com"));
  check(strays.length === 0, "its empty login was removed (Google logins left: " + strays.length + ")");
  await p.context().close();

  // 2. Driver signs in with username + password, connects Google
  p = await fresh();
  await p.locator("input[name=username]").fill("drew.smith");
  await p.locator("input[name=password]").fill("diesel-4821-ridge");
  await p.getByRole("button", { name: "Sign in", exact: true }).click();
  // they were given a starting password, so they're asked to pick their own
  const forced = p.getByRole("dialog", { name: "Pick your own password" });
  await forced.waitFor();
  await forced.locator("input[name=next]").fill("my-own-pass-9");
  await forced.locator("input[name=again]").fill("my-own-pass-9");
  await forced.getByRole("button", { name: "Save and continue" }).click();
  await forced.waitFor({ state: "detached" });
  await googleWindow(p, () => p.getByRole("button", { name: "Connect Google" }).click(), "drew@gmail.com");
  await p.locator(".google-link", { hasText: "Google: drew@gmail.com" }).waitFor();
  check(true, "driver connected Google from the footer");
  await p.getByRole("button", { name: "Sign out" }).click();
  await p.getByRole("button", { name: "Sign in with Google" }).waitFor();
  await p.context().close();

  // owner resets the password again (temp), to prove Google sign-in skips the prompt
  await seed((db) => setDoc(doc(db, "users", driverUid), { tempPassword: true }, { merge: true }));

  // 3. Driver signs in with Google
  p = await fresh();
  await googleWindow(p, () => p.getByRole("button", { name: "Sign in with Google" }).click(), "drew@gmail.com");
  await p.locator(".who-role", { hasText: "Driver" }).waitFor();
  check(await p.locator(".who-name", { hasText: "Drew Smith" }).count() === 1, "Google sign-in opens the driver's own account");
  await p.waitForTimeout(1500);
  check(await p.getByRole("dialog", { name: "Pick your own password" }).count() === 0, "no 'pick your own password' prompt after Google sign-in");
  const logins = await allLogins();
  check(logins.length === 1, "still one login for the driver (logins: " + logins.length + ")");
  await p.screenshot({ path: OUT + "/google-driver.png" });
  await p.context().close();

  // sign-in screen screenshot
  p = await fresh();
  await p.getByRole("button", { name: "Sign in with Google" }).waitFor();
  await p.screenshot({ path: OUT + "/google-signin.png" });
  await p.context().close();
} catch (e) {
  console.log("FAIL  " + (e.stack || e));
  failed++;
}
problems.forEach((x) => { console.log("FAIL  " + x); failed++; });
await browser.close();
server.kill();
await env.cleanup();
rmSync(SITE, { recursive: true, force: true });
console.log(failed ? `${failed} problem(s)` : "All Google sign-in checks passed");
process.exit(failed ? 1 : 0);
