// Rules (phase 3 step 10) in headless Chrome: with no model set up here, the page says so and a
// rule is built by hand as chips; it is tried over the mailbox on the device; saved into the
// journal; applied to mail already here (a new folder made); run by itself on new mail; and a
// message it moved says so, with undo. (Writing a rule from a sentence: apps/mail/tests.mote.)
//   servers as test/mail/sync.mjs;  node ~/mote/tests/real.mjs http://localhost:4877/signup test/mail/rules.mjs
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";

export default async (page) => {
  const out = [];
  try {
    await run(page, out);
  } catch (e) {
    out.push(`FAIL  threw: ${e.message}`);
  }
  return out;
};

const MAIL = "http://localhost:4883";

const post = async (to, subject, body, from = "noor@kestrel.example") => {
  const secret = readFileSync(process.env.IN_SECRET_FILE, "utf8").trim();
  const raw = Buffer.from([`From: Sender <${from}>`, `To: ${to}`, `Subject: ${subject}`, `Message-ID: <${Date.now()}${Math.random()}@kestrel.example>`, `Date: ${new Date().toUTCString()}`, "Content-Type: text/plain; charset=utf-8", "", body, ""].join("\r\n"));
  const time = Math.floor(Date.now() / 1000), spf = "pass";
  const sig = createHmac("sha256", secret).update(Buffer.concat([Buffer.from(`${time}.${from}.${to}.${spf}.`), raw])).digest("hex");
  return (await fetch("http://localhost:4886/in", { method: "POST", body: raw, headers: { "x-os-time": `${time}`, "x-os-from": from, "x-os-to": to, "x-os-spf": spf, "x-os-signature": sig } })).status;
};

const run = async (page, out) => {
  const ev = async (js) => { for (let i = 0; i < 20; i++) { try { return await page.eval(js); } catch { await page.sleep(100); } } return null; };
  const body = async () => (await ev(`document.body?.innerText ?? ""`)) ?? "";
  const until = async (fn, n = 100) => { for (let i = 0; i < n; i++) { if (await fn()) return true; await page.sleep(100); } return false; };
  const has = (t) => async () => (await body()).includes(t);
  const set = (sel, v) => ev(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); if (!i) return false; i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event("input", {bubbles: true})); return true })()`);
  const click = (t) => ev(`(() => { const b = [...document.querySelectorAll("button, a, label")].filter(e => e.textContent.trim() == ${JSON.stringify(t)})[0]; if (!b) return false; b.click(); return true })()`);
  const tick = (t) => ev(`(() => { const e = [...document.querySelectorAll("label, span, div")].find(e => e.childElementCount <= 1 && e.textContent.trim() == ${JSON.stringify(t)}); if (!e) return false; (e.closest("label") ?? e).click(); return true })()`);
  const text = async (id) => (await ev(`document.getElementById(${JSON.stringify(id)})?.textContent ?? ""`)) ?? "";
  const check = (what, ok, extra = "") => { const line = `${ok ? "pass" : "FAIL"}  ${what}${extra ? ` (${extra})` : ""}`; out.push(line); console.error(line); };
  const reload = async () => { await ev(`location.href = ${JSON.stringify(MAIL + "/")}`); await page.sleep(800); };

  await page.size(1280, 860);
  await page.send("WebAuthn.enable", {});
  await page.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } });
  const name = `rul${Date.now().toString(36).slice(-6)}`;
  const address = `${name}@os.email`;
  await until(has("Choose your address"));
  await set('input[aria-label="Name"]', name);
  await until(has("Available"), 100);
  await click("Continue");
  await until(has("Choose a password"));
  await set('input[type="password"]', "correct horse battery staple");
  await click("Continue");
  await until(async () => (await text("phrase")).split(" ").length == 12, 100);
  await click("Continue");
  await until(has("Add passkeys"), 400);
  await click("Add");
  await until(has("This device"), 400);
  await click("Continue");
  await until(has("Save your Emergency Kit"));
  await tick("I've stored it somewhere safe");
  await page.sleep(200);
  await click("Finish");
  await until(has("Password and phrase"), 300);
  await reload();
  await until(async () => (await body()).includes("Sign in with OS") || (await body()).includes("Journal"), 100);
  await click("Sign in with OS");
  await until(async () => (await body()).includes("Unlock with passkey") || (await body()).includes("Journal"), 200);
  await click("Unlock with passkey");
  check("signed in to mail through the identity app", await until(has("Journal"), 300));
  await post(address, "Invoice 2211", "Due in thirty days.", "billing@bright.example");
  await post(address, "Invoice 2212", "Due in thirty days.", "billing@bright.example");
  await post(address, "Lunch?", "Thursday?", "noor@kestrel.example");
  await post(address, "Invoice from a stranger", "Pay now.", "x@elsewhere.example");
  await until(async () => (await body()).includes("Invoice 2212") && (await body()).includes("Lunch?") && (await body()).includes("Invoice from a stranger"), 300);

  const pick = (n, v) => ev(`(() => { const s = [...document.querySelectorAll("select")][${n}]; if (!s) return false; s.value = ${JSON.stringify(v)}; s.dispatchEvent(new Event("input", {bubbles: true})); s.dispatchEvent(new Event("change", {bubbles: true})); return true })()`);
  const folderClick = (t) => ev(`(() => { const b = [...document.querySelectorAll("button")].find(e => e.textContent.trim().replace(/\\d+$/, "") == ${JSON.stringify(t)}); if (!b) return false; b.click(); return true })()`);
  const subjects = async () => (await ev(`[...document.querySelectorAll(".subject")].map(e => e.textContent)`)) ?? [];

  // The Rules page; no model set up here, so it says so.
  await click("Rules");
  check("the Rules page opens", await until(has("Say what should happen to which mail."), 100));
  await set('input[placeholder="Uber Eats and DoorDash orders go to Food"]', "Invoices from Bright go to Bills");
  await page.sleep(150);
  await click("Write rule");
  check("with no model set up, it says to build the rule by hand", await until(has("No model is set up here"), 100), await text("problems"));

  await click("Build it by hand");
  await until(has("Add by hand"), 50);
  // By hand: from bright.example, and the subject mentions "invoice"; move to Bills.
  await ev(`document.querySelector("details").open = true`);
  await page.sleep(150);
  await pick(0, "from"); await page.sleep(100);
  await pick(1, "domain"); await page.sleep(100);
  await set('input[placeholder="Value"]', "bright.example"); await page.sleep(100);
  await click("And"); await page.sleep(200);
  await pick(0, "subject"); await page.sleep(150);
  await pick(1, "contains"); await page.sleep(100);
  await set('input[placeholder="Value"]', "invoice"); await page.sleep(100);
  await click("And"); await page.sleep(200);
  await set('input[placeholder="Folder"]', "Bills"); await page.sleep(100);
  await click("Add action"); await page.sleep(200);
  const chips = await ev(`[...document.querySelectorAll(".chip")].map(e => e.textContent.trim())`);
  check("the chips say the rule in words", JSON.stringify(chips) == JSON.stringify(["sender is at bright.example", "subject mentions \"invoice\"", "move to Bills (new folder)"]), JSON.stringify(chips));
  check("tried over the mailbox here: two match, one nearly", await until(async () => (await text("tried")) == "Matches 2 messages here, nearly 1 more", 50), await text("tried"));
  await click("Save rule");
  check("saved: it is listed", await until(async () => (await ev(`document.querySelectorAll(".rule").length`)) == 1, 100));

  // Applied to mail already here: a new folder, the two moved.
  await click("Apply to mail here");
  check("applied to mail here", await until(has("2 changes made."), 100), await text("applied"));
  await ev(`document.querySelector('a[aria-label="Back"]').click()`);
  check("the inbox kept the others", await until(async () => { const s = await subjects(); return s.includes("Lunch?") && s.includes("Invoice from a stranger") && !s.includes("Invoice 2211"); }, 200), JSON.stringify(await subjects()));
  check("Bills is a folder now", await until(has("Bills"), 50));
  await folderClick("Bills");
  check("and holds the two", await until(async () => JSON.stringify((await subjects()).sort()) == JSON.stringify(["Invoice 2211", "Invoice 2212"]), 100), JSON.stringify(await subjects()));

  // New mail: the rule runs by itself.
  await post(address, "Invoice 2213", "Due in thirty days.", "billing@bright.example");
  check("a new invoice goes to Bills by itself", await until(async () => (await subjects()).includes("Invoice 2213"), 300), JSON.stringify(await subjects()));

  // Moved by, and undo.
  await ev(`[...document.querySelectorAll(".subject")].find(e => e.textContent == "Invoice 2213").click()`);
  check("the message says which rule moved it, and why", await until(async () => (await text("moved-by")).startsWith("Moved by “Invoices from Bright go to Bills” to Bills, because sender is at bright.example; subject mentions \"invoice\""), 100), await text("moved-by"));
  await click("Undo");
  await folderClick("Inbox");
  check("undo puts it back in the inbox", await until(async () => (await subjects()).includes("Invoice 2213"), 100), JSON.stringify(await subjects()));
};
