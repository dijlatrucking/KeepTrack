// The owner (and carrier admins, for their drivers) add people by their Gmail address.
import { db, doc, setDoc, deleteDoc, getDocs, collection, query, where, serverTimestamp } from "./fb.js";
import { h, field, input, select, btn, toast, friendlyError, guard, inviteCode } from "./ui.js";
import { personLabel } from "./login.js";
import { cleanEmail, EMAIL_RE } from "./google.js";
import { watch } from "./data.js";

export const ROLE_CHOICES = [
  { value: "driver", label: "Driver" },
  { value: "carrierAdmin", label: "Carrier admin" },
  { value: "dispatcher", label: "Dispatcher" },
];

// Adding someone = an invite tied to their Gmail address. The first time they tap "Sign in with Google"
// with that address, their account is made from it (role, carrier) and they're in.
export async function inviteByGmail(ctx, p) {
  const email = cleanEmail(p.email);
  if (!EMAIL_RE.test(email)) throw new Error("Enter their Gmail address (the Google account they'll sign in with).");
  if (["driver", "carrierAdmin"].includes(p.role) && !p.carrierId) throw new Error("Pick their carrier.");
  const mine = ctx.profile.role === "carrierAdmin" ? [where("carrierId", "==", p.carrierId)] : [];
  const taken = await getDocs(query(collection(db, "invites"), where("email", "==", email), where("used", "==", false), ...mine));
  if (!taken.empty) throw new Error(`${email} already has an invite waiting.`);
  const data = {
    email, name: String(p.name || "").trim(), phone: String(p.phone || "").trim(), role: p.role,
    carrierId: ["driver", "carrierAdmin"].includes(p.role) ? p.carrierId : null,
    used: false, createdBy: ctx.uid, createdAt: serverTimestamp(),
  };
  if (data.carrierId) data.carrierName = ctx.carrierName(data.carrierId);
  if (p.role === "dispatcher") Object.assign(data, { allCarriers: !!p.allCarriers, assignedCarriers: p.assignedCarriers || [] });
  await setDoc(doc(db, "invites", inviteCode()), data);
  return data;
}

// What to send someone you just added.
export function gmailMessage(person) {
  const site = location.origin + location.pathname.replace(/[^/]*$/, "");
  return `${person.name ? "Hi " + person.name.split(" ")[0] + ", y" : "Y"}ou're set up on KeepTrack.\nGo to ${site} and tap "Sign in with Google" with ${person.email}.`;
}
export function gmailShareCard(person) {
  const msg = gmailMessage(person);
  const phone = String(person.phone || "").replace(/[^\d+]/g, "");
  return h("section", { class: "card card-ok share-card" },
    h("div", { class: "card-head" }, h("h2", null, "Added")),
    h("p", { class: "muted small" }, `${personLabel(person)} can sign in with Google using ${person.email}. Let them know:`),
    h("pre", { class: "share-text" }, msg),
    h("div", { class: "row-inline" },
      btn("Copy message", async () => {
        try { await navigator.clipboard.writeText(msg); toast("Copied", "ok"); }
        catch (e) { toast("Couldn't copy. Press and hold the text to copy it.", "bad"); }
      }, "dark"),
      phone ? h("a", { class: "btn btn-ghost", href: `sms:${phone}?body=${encodeURIComponent(msg)}` }, "Text it") : null));
}

// "Add a person" form. onDone(person) gets the invite after it's saved.
// roles: which roles can be picked (a carrier admin only adds drivers to their own carrier).
export function addPersonForm(ctx, { onDone, onCancel, carrierId = "", role = "driver", roles = ROLE_CHOICES } = {}) {
  const roleSel = select("role", roles.map((r) => ({ ...r, selected: r.value === role })));
  const carrierSel = select("carrierId", [{ value: "", label: "Pick a carrier" }, ...ctx.carriers.map((c) => ({ value: c.id, label: c.name, selected: c.id === carrierId }))]);
  const carrierField = field("Carrier", carrierSel);
  const allBox = h("input", { type: "checkbox", name: "allCarriers" });
  const boxes = ctx.carriers.map((c) => h("label", { class: "check" }, h("input", { type: "checkbox", value: c.id, class: "disp-carrier" }), c.name));
  const dispBox = h("div", { class: "stack" }, h("span", { class: "field-label" }, "Carriers they work"),
    h("div", { class: "checks" }, h("label", { class: "check" }, allBox, h("strong", null, "All carriers")), boxes));
  const err = h("p", { class: "form-error", role: "alert" });
  const fixed = roles.length === 1 && carrierId;
  const sync = () => {
    carrierField.hidden = roleSel.value === "dispatcher" || !!fixed;
    dispBox.hidden = roleSel.value !== "dispatcher";
  };
  roleSel.addEventListener("change", sync);
  let busy = false;
  const form = h("form", { class: "stack", autocomplete: "off", onSubmit: async (e) => {
    e.preventDefault();
    if (busy) return;
    err.textContent = "";
    const p = {
      role: roleSel.value, carrierId: carrierSel.value, name: form.name.value, phone: form.phone.value, email: form.email.value,
      allCarriers: allBox.checked, assignedCarriers: [...form.querySelectorAll(".disp-carrier:checked")].map((x) => x.value),
    };
    busy = true;
    form.querySelectorAll("button").forEach((b) => (b.disabled = true));
    try {
      const r = await inviteByGmail(ctx, p);
      toast(`${p.name || r.email} can sign in with Google now`, "ok");
      onDone && onDone(r);
    } catch (x) {
      err.textContent = friendlyError(x);
      form.querySelectorAll("button").forEach((b) => (b.disabled = false));
    }
    busy = false;
  } },
    h("div", { class: "form-grid" },
      roles.length > 1 ? field("Role", roleSel) : null, carrierField,
      field("Full name", input("name", { required: true, autocomplete: "off" })),
      field("Phone", input("phone", { type: "tel", autocomplete: "off" }))),
    field("Gmail address", input("email", { type: "email", required: true, autocomplete: "off", autocapitalize: "none", spellcheck: "false", placeholder: "name@gmail.com" }), "The Google account they'll sign in with."),
    dispBox,
    err,
    h("div", { class: "row-inline" }, btn("Add person", null, "primary", { type: "submit" }), onCancel ? btn("Cancel", onCancel, "ghost") : null));
  sync();
  return form;
}

// People added by Gmail who haven't signed in yet, with a way to take the invite back.
export function waitingInvites(ctx, constraints = []) {
  const body = h("div");
  ctx.sub(watch(query(collection(db, "invites"), where("used", "==", false), ...constraints), (r) => {
    const rows = r.filter((i) => i.email);
    body.replaceChildren(rows.length ? h("div", { class: "list" },
      h("div", { class: "muted small" }, "Added, haven't signed in yet"),
      rows.map((i) => h("div", { class: "row invite-row" },
        h("div", { class: "grow" }, h("div", { class: "strong" }, i.name || i.email),
          h("div", { class: "muted small" }, [i.email, ROLE_CHOICES.find((x) => x.value === i.role)?.label, i.carrierName].filter(Boolean).join(" · "))),
        h("div", { class: "row-meta" },
          btn("Copy message", async () => { try { await navigator.clipboard.writeText(gmailMessage(i)); toast("Copied", "ok"); } catch (_) {} }, "ghost", { class: "btn btn-ghost btn-sm" }),
          btn("Cancel invite", () => guard(() => deleteDoc(doc(db, "invites", i.id)), "Invite cancelled"), "ghost", { class: "btn btn-ghost btn-sm danger" }))))) : "");
  }));
  return body;
}
