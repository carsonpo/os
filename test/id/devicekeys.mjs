// A trusted device and passkeys added later (the owner's case, 2 December: a security key added in
// one browser would not unlock another that was trusted before it). In headless Chrome: sign up
// with this device's passkey (the device is trusted with it); add a security key here, which also
// gets a layer of this device's record; Lock, and the security key alone unlocks; Lock, sign in
// with the password and phrase, touching the security key, and the record keeps both; Lock, and
// it unlocks again with one touch.
//   identity on 4877 (sh test/dev/up.sh id)
//   node ~/mote/tests/real.mjs http://localhost:4877/signup test/id/devicekeys.mjs
export default async (page) => {
  const out = [];
  const check = (what, ok, seen = "") => out.push(`${ok ? "pass" : "FAIL"}  ${what}${seen === "" ? "" : ` (${seen})`}`);
  const ev = async (js) => { for (let i = 0; i < 20; i++) { try { return await page.eval(js); } catch { await page.sleep(100); } } return null; };
  const body = async () => (await ev(`document.body?.innerText ?? ""`)) ?? "";
  const until = async (fn, n = 100) => { for (let i = 0; i < n; i++) { if (await fn()) return true; await page.sleep(100); } return false; };
  const has = (t) => async () => (await body()).includes(t);
  const click = (t) => ev(`(() => { const b = [...document.querySelectorAll("button, a, label")].find(e => e.textContent.trim() == ${JSON.stringify(t)} || e.getAttribute("aria-label") == ${JSON.stringify(t)}); if (!b) return false; b.click(); return true })()`);
  const set = (sel, v) => ev(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); if (!i) return false; i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event("input", {bubbles: true})); return true })()`);
  const field = (label, v) => ev(`(() => { const l = [...document.querySelectorAll("span, div, label")].find(e => e.childElementCount == 0 && e.textContent.trim() == ${JSON.stringify(label)}); const i = l?.parentElement?.querySelector("input"); if (!i) return false; i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event("input", {bubbles: true})); return true })()`);
  const tick = (t) => ev(`(() => { const e = [...document.querySelectorAll("label, span, div")].find(e => e.childElementCount <= 1 && e.textContent.trim() == ${JSON.stringify(t)}); if (!e) return false; (e.closest("label") ?? e).click(); return true })()`);
  const said = async () => (await ev(`document.getElementById("said")?.textContent ?? ""`)) || "";
  const passkeys = async () => (await ev(`[...document.querySelectorAll("*")].filter(e => e.childElementCount == 0 && /^Added /.test(e.textContent)).length`)) ?? 0;
  try {
    await page.size(1280, 820);
    await page.send("WebAuthn.enable", {});
    await page.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } });
    const name = `dk${Date.now().toString(36).slice(-6)}`;
    await until(has("Choose your address"));
    await set('input[aria-label="Name"]', name);
    await until(has("Available"), 100);
    await click("Continue");
    await until(has("Choose a password"));
    await set('input[type="password"]', "correct horse battery staple");
    await click("Continue");
    await until(async () => ((await ev(`document.getElementById("phrase")?.textContent ?? ""`)) ?? "").split(" ").length == 12, 100);
    const phrase = await ev(`document.getElementById("phrase").textContent`);
    await click("Continue");
    await until(has("Add passkeys"), 400);
    await click("Add");
    await until(has("This device"), 400);
    await click("Continue");
    await until(has("Save your Emergency Kit"));
    await tick("I've stored it somewhere safe");
    await page.sleep(100);
    await click("Finish");
    check("an account, this device trusted with its one passkey", await until(has("Signed in. Your keys"), 300) && (await body()).includes("Trusted"));

    // A security key, added here. (Chrome answers from the authenticator added last.)
    await page.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "usb", hasResidentKey: false, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } });
    await set('input[placeholder^="Name a second passkey"]', "YubiKey");
    await page.sleep(100);
    await click("Add a passkey");
    check("a security key is added", await until(async () => (await body()).includes("YubiKey"), 400), await said());

    await click("Lock");
    await until(has("Unlock with passkey"), 200);
    await click("Unlock with passkey");
    check("Lock, and the security key alone unlocks this device", await until(has("Signed in. Your keys"), 400), await said());

    // A full sign-in here keeps the record's passkeys, and adds the one touched.
    await click("Lock");
    await until(has("Use password instead"), 200);
    await click("Use password instead");
    await until(has("Phrase"));
    await field("Address", `${name}@os.email`);
    await field("Password", "correct horse battery staple");
    await field("Phrase", phrase);
    await click("Continue");
    check("a full sign-in on the trusted device", await until(has("Signed in. Your keys"), 400), await said());
    check("still trusted", (await body()).includes("Trusted"));
    await click("Lock");
    await until(has("Unlock with passkey"), 200);
    await click("Unlock with passkey");
    check("and one touch unlocks it after", await until(has("Signed in. Your keys"), 400), `${await said()} / ${(await body()).slice(0, 200).replaceAll("\n", " | ")}`);
    check("two passkeys on the account", (await passkeys()) == 2, `${await passkeys()}`);
  } catch (e) {
    out.push(`FAIL  threw: ${e.message}`);
  }
  return out;
};
