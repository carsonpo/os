// The mailbox on the device (phase 3 step 5) in headless Chrome: an account made at the identity
// app; mail signed in to through it; mail posted to apps/carrier as the Email Worker posts it,
// appearing on its own, written into the journal; a reopened page signing in again and showing the
// mailbox from its sealed cache, with nothing written twice; no plaintext in the cache.
//   identity on 4877, mail on 4883 (ID_BACKEND=http://localhost:4878), carrier on 4885
//   (MAIL_BACKEND=http://localhost:4884, OPERATOR_PK, IN_SECRET); IN_SECRET_FILE for this script.
//   node ~/mote/tests/real.mjs http://localhost:4877/signup test/mail/sync.mjs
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
const IN = "http://localhost:4886/in";

// A message posted as the Email Worker posts it (deploy/cloudflare/email-worker.js).
const post = async (to, subject, body) => {
  const secret = readFileSync(process.env.IN_SECRET_FILE, "utf8").trim();
  const raw = Buffer.from([`From: Noor Haddad <noor@kestrel.example>`, `To: ${to}`, `Subject: ${subject}`, `Message-ID: <${Date.now()}@kestrel.example>`, `Date: ${new Date().toUTCString()}`, "Content-Type: text/plain", "", body, ""].join("\r\n"));
  const time = Math.floor(Date.now() / 1000), from = "noor@kestrel.example", spf = "pass";
  const sig = createHmac("sha256", secret).update(Buffer.concat([Buffer.from(`${time}.${from}.${to}.${spf}.`), raw])).digest("hex");
  const r = await fetch(IN, { method: "POST", body: raw, headers: { "x-os-time": `${time}`, "x-os-from": from, "x-os-to": to, "x-os-spf": spf, "x-os-signature": sig } });
  return r.status;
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

  await page.size(1280, 820);
  await page.send("WebAuthn.enable", {});
  await page.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } });

  // An account (and this device trusted by it).
  const name = `box${Date.now().toString(36).slice(-6)}`;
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
  check("an account is made", await until(has("Password and phrase"), 300));

  // Mail, signed in to through the identity app (one touch: the device is trusted).
  const signIn = async () => {
    await ev(`location.href = ${JSON.stringify(MAIL + "/")}`);
    await page.sleep(500);
    await until(async () => (await body()).includes("Sign in with OS") || (await body()).includes("Journal"), 100);
    await click("Sign in with OS");
    await until(async () => (await body()).includes("Unlock with passkey") || (await body()).includes("Journal"), 200);
    await click("Unlock with passkey");
    return until(has("Journal"), 300);
  };
  check("mail is signed in to through the identity app", await signIn(), (await body()).slice(0, 200).replaceAll("\n", " | "));
  check("the address is the account's", (await body()).includes(address));

  // Mail arrives while the page is open: it appears by itself, written into the journal.
  check("a message is taken at the door", (await post(address, "The plans for Thursday", "Bring the drawings.")) == 200);
  check("it appears in the inbox by itself", await until(has("The plans for Thursday"), 300), (await text("synced")) + " " + (await text("said")));
  check("written into the journal as entry 1", await until(async () => (await text("synced")).includes("entry 1"), 100), await text("synced"));
  await post(address, "Second thoughts", "Friday is better.");
  check("a second message makes entry 2", await until(async () => (await body()).includes("Second thoughts") && (await text("synced")).includes("entry 2"), 300), await text("synced"));

  // The cache, in the site's private files: sealed, nothing of the mail in it.
  const cache = await ev(`(async () => { const walk = async (d, path) => { for await (const [n, h] of d.entries()) { if (h.kind == "directory") { const f = await walk(h, path + n + "/"); if (f) return f; } else if (n.endsWith(".box")) { return new TextDecoder("latin1").decode(await (await h.getFile()).arrayBuffer()); } } return null; }; return await walk(await navigator.storage.getDirectory(), ""); })()`);
  check("the mailbox is cached in the site's private files, sealed", !!cache && !cache.includes("Thursday") && !cache.includes("Noor"), cache ? `${cache.length} bytes` : "no cache file");

  // Reopened: signed in again, the mailbox from the cache, nothing written twice.
  check("a reopened page signs in again", await signIn());
  check("and shows the mailbox, the journal still at entry 2", await until(async () => (await body()).includes("The plans for Thursday") && (await body()).includes("Second thoughts") && (await text("synced")).includes("entry 2"), 200), await text("synced"));
  await page.sleep(1500);
  const subjects = await ev(`[...document.querySelectorAll(".subject")].map(e => e.textContent)`);
  check("each message once", JSON.stringify(subjects?.slice().sort()) == JSON.stringify(["Second thoughts", "The plans for Thursday"]), JSON.stringify(subjects));
};
