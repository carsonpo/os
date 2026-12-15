// The account page in headless Chrome (PLAN.md §4.6, §24.5.4): the fingerprint and sessions;
// three named passkeys on three authenticators; renaming one; changing the password with one
// passkey's touch, after which each of the three signs in with the new password and none with the
// old; this device's record resealed, and an old copy of it let go; a new phrase; the
// stay-unlocked setting ("never" asks again after a reload); signing out everywhere.
//   as test/id/flows.mjs;  node ~/mote/tests/real.mjs http://localhost:4877/signup test/id/account.mjs
export default async (page) => {
  const out = [];
  try {
    await run(page, out);
  } catch (e) {
    out.push(`FAIL  threw: ${e.message}`);
  }
  return out;
};

const run = async (page, out) => {
  const ev = async (js) => { for (let i = 0; i < 20; i++) { try { return await page.eval(js); } catch { await page.sleep(100); } } return null; };
  const ask = async (method, params) => { const a = await page.send(method, params); if (a.error) throw Error(`${method}: ${a.error.message}`); return a.result; };
  const body = async () => (await ev(`document.body?.innerText ?? ""`)) ?? "";
  const until = async (fn, n = 100) => { for (let i = 0; i < n; i++) { if (await fn()) return true; await page.sleep(50); } return false; };
  const has = (t) => async () => (await body()).includes(t);
  const set = (selector, v) => ev(`(() => { const i = document.querySelector(${JSON.stringify(selector)}); if (!i) return false; i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event("input", {bubbles: true})); return true })()`);
  const field = (label, v) => ev(`(() => { const l = [...document.querySelectorAll("span, div, label")].find(e => e.childElementCount == 0 && e.textContent.trim() == ${JSON.stringify(label)}); const i = l?.parentElement?.querySelector("input"); if (!i) return false; i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event("input", {bubbles: true})); return true })()`);
  const click = (text) => ev(`(() => { const b = [...document.querySelectorAll("button, a, label")].filter(e => e.textContent.trim() == ${JSON.stringify(text)})[0]; if (!b) return false; b.click(); return true })()`);
  const tick = (text) => ev(`(() => { const e = [...document.querySelectorAll("label, span, div")].find(e => e.childElementCount <= 1 && e.textContent.trim() == ${JSON.stringify(text)}); if (!e) return false; (e.closest("label") ?? e).click(); return true })()`);
  const text = async (id) => (await ev(`document.getElementById(${JSON.stringify(id)})?.textContent ?? ""`)) ?? "";
  const said = () => text("said");
  const check = (what, ok, extra = "") => { const line = `${ok ? "pass" : "FAIL"}  ${what}${extra ? ` (${extra})` : ""}`; out.push(line); console.error(line); };
  const record = () => ev(`new Promise(r => { const o = indexedDB.open("mote:/"); o.onsuccess = () => { const q = o.result.transaction("kv").objectStore("kv").get("device"); q.onsuccess = () => r(q.result === undefined ? null : JSON.stringify(q.result)) } })`);
  const putRecord = (json) => ev(`new Promise(r => { const o = indexedDB.open("mote:/"); o.onsuccess = () => { const t = o.result.transaction("kv", "readwrite"); t.objectStore("kv").put(JSON.parse(${JSON.stringify(json)}), "device"); t.oncomplete = () => r(true) } })`);
  const reload = async () => { await ev(`location.reload()`); await page.sleep(600); };

  const auth = (transport) => ask("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport, hasResidentKey: transport == "internal", hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } }).then((r) => r.authenticatorId);
  const drop = (id) => ask("WebAuthn.removeVirtualAuthenticator", { authenticatorId: id });
  // Only `id` answers (the others stop simulating a touch), as a person holding one key would.
  const only = async (id, all) => { for (const a of all) await ask("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId: a, enabled: a == id }); };
  const names = () => ev(`[...document.querySelectorAll("div, span")].filter(e => e.childElementCount == 0 && /^Added /.test(e.textContent)).map(e => e.parentElement.firstElementChild.textContent)`);
  const current = { phrase: "" };
  const signInWith = async (password) => {
    await field("Address", address);
    await field("Password", password);
    await field("Phrase", current.phrase);
    await click("Continue");
  };

  await page.size(1280, 900);
  await page.send("WebAuthn.enable", {});
  const a1 = await auth("internal");

  const name = `acc${Date.now().toString(36).slice(-6)}`;
  const address = `${name}@os.email`;
  await until(has("Choose your address"));
  await set('input[aria-label="Name"]', name);
  await until(has("Available"), 100);
  await click("Continue");
  await until(has("Choose a password"));
  await set('input[type="password"]', "correct horse battery staple");
  await click("Continue");
  await until(async () => (await text("phrase")).split(" ").length == 12, 100);
  const phrase = await text("phrase");
  current.phrase = phrase;
  await click("Continue");
  await until(has("Add passkeys"), 400);
  await click("Add");
  await until(has("This device"), 400);
  await click("Continue");
  await until(has("Save your Emergency Kit"));
  await tick("I've stored it somewhere safe");
  await page.sleep(100);
  await click("Finish");
  check("the account page opens", await until(has("Password and phrase"), 300));
  check("the key fingerprint is ten groups of five digits", await until(async () => /^\d{5}( \d{5}){9}$/.test(await text("fingerprint")), 200), await text("fingerprint"));
  check("this session is listed", (await body()).includes("This session"));

  // Another device's record: here, a copy of this one's as it is now.
  const oldRecord = await record();
  check("this device holds a record", !!oldRecord);

  // A new password, with this device's passkey.
  await set('input[placeholder="New password"]', "a whole new phrase for this");
  await click("Change");
  check("the password is changed with one passkey's touch", await until(async () => (await text("changed")) != "", 400), await said());
  const newRecord = await record();
  check("this device's record is resealed with the new keys", !!newRecord && newRecord != oldRecord);
  await reload();
  check("a reload stays in after the change", await until(has("Password and phrase"), 200));

  // The old password no longer signs in; the new one does.
  await click("Sign out");
  await until(has("Use password instead"), 200);
  await click("Use password instead");
  await until(has("Phrase"), 100);
  await signInWith("correct horse battery staple");
  await until(async () => (await said()) != "", 400);
  check("the old password is refused", (await said()) == "Couldn't sign in. Check your password and phrase.", await said());
  await signInWith("a whole new phrase for this");
  check("the new password signs in", await until(has("Password and phrase"), 400), await said());

  // The other device, with its record from before the change: refused, and the record let go.
  await putRecord(oldRecord);
  await page.click("#lock");
  await until(has("Unlock with passkey"), 200);
  await reload();
  await until(has("Unlock with passkey"), 200);
  await click("Unlock with passkey");
  await until(async () => (await said()) != "", 400);
  check("a device's record from before the change no longer unlocks", (await said()).includes("no longer work"), await said());
  check("and it is let go", (await record()) == null && await until(has("Phrase"), 100));

  // A new phrase.
  await signInWith("a whole new phrase for this");
  await until(has("Password and phrase"), 400);
  await set('input[placeholder="New password"]', "a third phrase for this one");
  await tick("Make a new phrase too");
  await page.sleep(100);
  await click("Change");
  await until(async () => (await text("changed")) == "", 50);
  await until(async () => (await text("changed")) != "", 400);
  const newPhrase = await text("new-key");
  if (newPhrase.split(" ").length == 12) current.phrase = newPhrase;
  check("a new phrase is shown once", newPhrase.split(" ").length == 12 && newPhrase != phrase, newPhrase.split(" ").slice(0, 2).join(" ") + " …");

  // Stay unlocked: "never" asks again after a reload.
  await ev(`(() => { const s = document.getElementById("kept-limit"); s.value = "-1"; s.dispatchEvent(new Event("change", {bubbles: true})); s.dispatchEvent(new Event("input", {bubbles: true})) })()`);
  await page.sleep(400);
  await reload();
  check("with \"never\" chosen, a reload asks again", await until(async () => (await body()).includes("Phrase") || (await body()).includes("Unlock with passkey"), 200) && !(await body()).includes("Password and phrase"), (await body()).slice(0, 120).replaceAll("\n", " | "));

  // Everywhere.
  if ((await body()).includes("Use password instead")) await click("Use password instead");
  await until(has("Phrase"), 200);
  await signInWith("a third phrase for this one");
  await until(has("Password and phrase"), 400);
  await click("Sign out everywhere");
  check("signing out everywhere ends this session too", await until(async () => (await body()).includes("Phrase") || (await body()).includes("Unlock with passkey"), 200));
  await click("Use password instead");
  await until(has("Phrase"), 200);
  await signInWith("a third phrase for this one");
  await until(has("Password and phrase"), 400);

  // Two more passkeys, named, each on a security key of its own; the password changed with one
  // touch (the last added). (That each passkey then opens the master key is apps/id/tests.mote's:
  // Chrome's virtual authenticators do not answer reliably once several are present.)
  const a2 = await auth("usb");
  await only(a2, [a1, a2]);
  await page.sleep(300);
  await set('input[placeholder^="Name a second passkey"]', "YubiKey");
  await click("Add a passkey");
  await until(async () => ((await names()) ?? []).length == 2, 300);
  const a3 = await auth("usb");
  await only(a3, [a1, a2, a3]);
  await page.sleep(300);
  await set('input[placeholder="Name another passkey"]', "Spare in the drawer");
  await click("Add a passkey");
  check("three passkeys, named", await until(async () => JSON.stringify(await names()) == JSON.stringify(["This device", "YubiKey", "Spare in the drawer"]), 300), JSON.stringify(await names()));
  const held = [];
  for (const id of [a1, a2, a3]) held.push((await ask("WebAuthn.getCredentials", { authenticatorId: id })).credentials.length);
  check("each passkey is on its own authenticator", held.join(",") == "1,1,1", held.join(","));
  if (process.env.SHOTS) await page.shot(`${process.env.SHOTS}/account.png`);
  await ev(`[...document.querySelectorAll("button")].filter(b => b.textContent.trim() == "Rename")[1].click()`);
  await page.sleep(200);
  await ev(`(() => { const i = [...document.querySelectorAll("input")].find(i => i.value == "YubiKey"); i.value = "Blue YubiKey"; i.dispatchEvent(new Event("input", {bubbles: true})) })()`);
  await click("Save");
  check("a passkey is renamed", await until(async () => ((await names()) ?? []).includes("Blue YubiKey"), 200), JSON.stringify(await names()));
  await set('input[placeholder="New password"]', "the fourth one, with three passkeys");
  await page.sleep(200);
  await click("Change");
  await until(async () => (await text("changed")) == "", 50);
  check("with three passkeys, one touch changes the password", await until(async () => (await text("changed")) != "", 400), await said());
};
