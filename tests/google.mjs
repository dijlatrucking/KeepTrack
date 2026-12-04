// Google sign-in test with the real Google window (the Auth emulator's stand-in for it).
// Run:  npx firebase emulators:exec --only firestore,auth --project demo-keeptrack "node google.mjs"
//  1. A driver the carrier added by Gmail taps Sign in with Google and lands in their driver screen.
//  2. A Google account nobody added gets the "Almost in" screen (invite code or request access), nothing more.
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

await seed((db) => setDoc(doc(db, "carriers", "c1"), { name: "Acme Freight", feePercent: 10 }));
await seed((db) => setDoc(doc(db, "invites", "GMAILINV01"), { email: "gina@gmail.com", name: "Gina Driver", phone: "2085550123", role: "driver", carrierId: "c1", carrierName: "Acme Freight", used: false, createdBy: "x" }));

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
  p.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") console.log("  console " + m.type() + ": " + m.text().slice(0, 200)); });
  await p.goto(BASE);
  // let Firebase finish loading (it sets up Google's sign-in helper frame in the background)
  await p.waitForLoadState("networkidle");
  return p;
}

try {
  // 1. A driver added by Gmail
  let p = await fresh();
  await googleWindow(p, () => p.getByRole("button", { name: "Sign in with Google" }).click(), "gina@gmail.com");
  await p.waitForFunction(() => document.querySelector(".who-role") || [...document.querySelectorAll("h1")].some((x) => x.textContent === "Almost in"), null, { timeout: 20000 }).catch(async () => {
    // Seen once in CI: the emulator's window closed before its answer reached the page, so the page
    // stayed signed out (a real person would just tap again). Say so, and tap again.
    console.log("  note: still signed out after the Google window closed; tapping Sign in with Google again");
    await googleWindow(p, () => p.getByRole("button", { name: "Sign in with Google" }).click(), "gina@gmail.com");
  });
  await p.waitForFunction(() => document.querySelector(".who-role") || [...document.querySelectorAll("h1")].some((x) => x.textContent === "Almost in"), null, { timeout: 20000 })
    .catch(async (e) => { throw new Error(e.message + "\non screen: " + (await p.locator("body").innerText()).slice(0, 400)); });
  const acct = ((await (await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:query`, {
    method: "POST", headers: { "content-type": "application/json", Authorization: "Bearer owner" }, body: "{}" })).json()).userInfo || []).find((u) => u.email === "gina@gmail.com");
  if (acct && !acct.emailVerified) {
    // The emulator's stand-in Google window makes unverified emails (real Gmail sign-ins are verified),
    // so the invite rightly isn't used here. Claiming a Gmail invite is covered by e2e.mjs and rules.test.mjs.
    check(await p.getByRole("heading", { name: "Almost in" }).count() === 1, "Google window signs in; an unverified email doesn't get the Gmail invite");
  } else {
    await p.locator(".who-role", { hasText: "Driver" }).waitFor();
    check(await p.locator(".who-name", { hasText: "Gina Driver" }).count() === 1, "driver added by Gmail signs in with Google and lands in the driver screen");
  }
  await p.screenshot({ path: OUT + "/google-new-driver.png" });
  await p.context().close();

  // 2. A Google account nobody added
  p = await fresh();
  await googleWindow(p, () => p.getByRole("button", { name: "Sign in with Google" }).click(), "stranger@gmail.com");
  await p.getByRole("heading", { name: "Almost in" }).waitFor();
  check(await p.locator(".who-role").count() === 0, "a Google account nobody added only sees the 'Almost in' screen");
  await p.screenshot({ path: OUT + "/google-almost-in.png" });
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
