// Mail on this device without the identity app, and without the server (phase 3 step 9) in
// headless Chrome: after Lock, a passkey unlocks mail from its own device record; with the server out of
// reach the mailbox still opens, from the sealed cache; with the old session gone, the app signs
// in again by itself (a challenge signed with the mail signing key); and notifications can be
// turned on (their sealed previews are tested in test/carrier).
//   servers as test/mail/sync.mjs;  node ~/mote/tests/real.mjs http://localhost:4877/signup test/mail/offline.mjs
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

const post = async (to, subject, body) => {
  const secret = readFileSync(process.env.IN_SECRET_FILE, "utf8").trim();
  const raw = Buffer.from([`From: Noor Haddad <noor@kestrel.example>`, `To: ${to}`, `Subject: ${subject}`, `Message-ID: <${Date.now()}${Math.random()}@kestrel.example>`, `Date: ${new Date().toUTCString()}`, "Content-Type: text/plain; charset=utf-8", "", body, ""].join("\r\n"));
  const time = Math.floor(Date.now() / 1000), from = "noor@kestrel.example", spf = "pass";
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
  // Lock (the kept session goes), then reload: the device record's one touch is what is left.
  const locked = async () => { await ev(`document.getElementById("lock")?.click()`); await page.sleep(300); await reload(); };
  const reload = async () => { await ev(`location.href = ${JSON.stringify(MAIL + "/")}`); await page.sleep(800); };

  await page.size(1280, 860);
  await page.send("WebAuthn.enable", {});
  await page.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } });
  const name = `off${Date.now().toString(36).slice(-6)}`;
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
  await post(address, "Before the trip", "Pack the maps.");
  await post(address, "Ferry times", "The 9:40 from the north pier.");
  await until(async () => (await body()).includes("Ferry times") && (await body()).includes("Before the trip"), 300);

  // A device record of mail's own: one touch now.
  await click("Unlock with a passkey here");
  check("this device can open mail with a passkey from now on", await until(async () => !(await body()).includes("Unlock with a passkey here"), 200), await text("said"));

  // Reopened: no identity app, one touch.
  await locked();
  check("a reopened page offers its own passkey unlock", await until(has("This device can open your mail with a passkey."), 200), (await body()).slice(0, 200).replaceAll("\n", " | "));
  await click("Unlock with passkey");
  check("one touch opens the mailbox, the identity app not asked", await until(async () => (await body()).includes("Ferry times") && (await body()).includes("Before the trip"), 200) && (await ev(`location.host`)) == "localhost:4883", await text("said"));

  // The server out of reach: the mailbox still opens, from the sealed cache.
  await page.send("Network.enable", {});
  await page.send("Network.setBlockedURLs", { urls: ["*://localhost:4883/rpc/*", "*://localhost:4883/live*", "*://localhost:4884/*"] });
  await locked();
  await until(async () => (await body()).includes("Unlock with passkey") || (await body()).includes("Journal"), 200);
  await click("Unlock with passkey");
  check("with the server out of reach, the mailbox opens from the cache", await until(async () => (await body()).includes("Ferry times") && (await body()).includes("Before the trip"), 200), (await body()).slice(0, 240).replaceAll("\n", " | "));
  await page.send("Network.setBlockedURLs", { urls: [] });

  // The session gone (cookies cleared): the app signs itself in again, and mail flows.
  await page.send("Network.clearBrowserCookies", {});
  await locked();
  await until(async () => (await body()).includes("Unlock with passkey") || (await body()).includes("Journal"), 200);
  await click("Unlock with passkey");
  await until(has("Ferry times"), 200);
  await post(address, "After the trip", "Welcome back.");
  check("with the session gone, the app signs in again by itself and new mail arrives", await until(has("After the trip"), 300), await text("synced"));

  // Notifications: allowed, this device signed up with a preview key of its own.
  await page.browser("Browser.grantPermissions", { permissions: ["notifications"], origin: MAIL });
  const offered = await until(has("Tell me about new mail"), 50);
  await click("Tell me about new mail");
  const on = await until(async () => !(await body()).includes("Tell me about new mail"), 200);
  const why = ((await body()).match(/[^\n]*needs the built app[^\n]*/) ?? [""])[0];
  if (!on && why) out.push(`skip  notifications: ${why} (a real device: docs/DEVICES.md)`);
  else check("notifications are turned on for this device", offered && on);
};
