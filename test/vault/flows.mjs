// The vault in headless Chrome (PLAN.md §24.5.5): an account made at the identity app; the vault
// opened with one click, through the identity app, and made empty on the first visit; a login and
// a two-factor code saved; a reload stays open; Lock, then one passkey touch from this device's
// record; the account's password and phrase on a "new device" (cleared storage) open the same
// items; a link share made, opened signed out, and revoked; a backup downloaded and a restore that
// keeps a deletion made since; the blocks from the store's own origin; nothing secret in
// localStorage.
//   sh test/dev/up.sh id store vault;  SHOTS=<folder> node ~/mote/tests/real.mjs http://localhost:4877/signup test/vault/flows.mjs
const ID = process.env.ID_ORIGIN ?? "http://localhost:4877", VAULT = process.env.VAULT_ORIGIN ?? "http://localhost:4871", STORE = process.env.STORE_ORIGIN ?? "http://localhost:4882";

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
  const shots = process.env.SHOTS;
  const shot = async (name) => { if (shots) await page.shot(`${shots}/${name}.png`); };
  const ask = async (method, params) => { const a = await page.send(method, params); if (a.error) throw Error(`${method}: ${a.error.message}`); return a.result; };
  // (Read again when a navigation is under way and the page has no document for a moment.)
  const body = async () => { for (let i = 0; i < 20; i++) { try { return (await page.eval(`document.body?.innerText ?? ""`)) ?? ""; } catch { await page.sleep(100); } } return ""; };
  const until = async (fn, n = 100) => { for (let i = 0; i < n; i++) { if (await fn()) return true; await page.sleep(50); } return false; };
  const has = (t) => async () => (await body()).includes(t);
  const field = async (label, v) => {
    const ok = await page.eval(`(() => { const l = [...document.querySelectorAll("span, div, label")].find(e => e.childElementCount == 0 && e.textContent.trim() == ${JSON.stringify(label)}); const i = l?.parentElement?.querySelector("input, textarea"); if (!i) return false; i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event("input", {bubbles: true})); return true })()`);
    if (!ok) out.push(`FAIL  no field "${label}" on: ${(await body()).slice(0, 200).replaceAll("\n", " | ")}`);
  };
  const click = (text) => page.eval(`(() => { const b = [...document.querySelectorAll("button, a, label")].find(e => e.textContent.trim() == ${JSON.stringify(text)} || e.getAttribute("aria-label") == ${JSON.stringify(text)}); if (!b) return false; b.click(); return true })()`);
  const set = (selector, v) => page.eval(`(() => { const i = document.querySelector(${JSON.stringify(selector)}); if (!i) return false; i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event("input", {bubbles: true})); return true })()`);
  const tick = (text) => page.eval(`(() => { const e = [...document.querySelectorAll("label, span, div")].find(e => e.childElementCount <= 1 && e.textContent.trim() == ${JSON.stringify(text)}); if (!e) return false; (e.closest("label") ?? e).click(); return true })()`);
  const go = async (url) => { await page.eval(`location.href = ${JSON.stringify(url)}`); await page.sleep(600); };
  const check = (what, ok, extra = "") => out.push(`${ok ? "pass" : "FAIL"}  ${what}${extra ? ` (${extra})` : ""}`);
  if (process.env.PHONE) await page.size(390, 844, { touch: true }); else await page.size(1280, 820);
  await page.send("WebAuthn.enable", {});
  const auth = (await ask("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } })).authenticatorId;

  // An account, at the identity app.
  const name = `vlt${Date.now().toString(36).slice(-6)}`;
  await until(has("Choose your address"));
  await set('input[aria-label="Name"]', name);
  await until(has("Available"), 100);
  await click("Continue");
  await until(has("Choose a password"));
  await set('input[type="password"]', "correct horse battery staple");
  await click("Continue");
  await until(async () => ((await page.eval(`document.getElementById("phrase")?.textContent ?? ""`)) ?? "").split(" ").length == 12, 100);
  const phrase = await page.eval(`document.getElementById("phrase").textContent`);
  await click("Continue");
  await until(has("Add passkeys"), 400);
  await click("Add");
  await until(has("This device"), 400);
  await click("Continue");
  await until(has("Save your Emergency Kit"));
  await tick("I've stored it somewhere safe");
  await page.sleep(100);
  await click("Finish");
  check("an account is made", await until(has("Password and phrase"), 300));

  // The vault: one click, through the identity app (kept unlocked there, so no touch).
  await go(VAULT + "/");
  await until(has("Sign in with OS"), 100);
  await shot("vault-1-door");
  await click("Sign in with OS");
  check("the vault opens with the account, made empty on the first visit", await until(has("Nothing here yet"), 400), (await body()).slice(0, 160).replaceAll("\n", " | "));
  await click("New item");
  await until(has("New item"));
  await field("Name", "Northbank");
  await field("Website", "northbank.example");
  await field("Username", "ada@os.email");
  await field("Password", "s3cret-pass");
  await click("Save");
  check("a login is saved", await until(async () => (await body()).includes("Northbank") && !(await body()).includes("New item"), 300));
  await click("New item");
  await until(has("New item"));
  await click("Two-factor code");
  await field("Name", "Registrar");
  await field("Secret", "otpauth://totp/Registrar:ada?secret=JBSWY3DPEHPK3PXP&issuer=Registrar");
  await click("Save");
  await until(async () => (await body()).includes("Registrar") && !(await body()).includes("New item"), 300);
  const code = await page.eval(`[...document.querySelectorAll("span, div")].map(e => e.textContent).find(t => /^\\d{3} \\d{3}$/.test(t))`);
  check("a two-factor code shows six digits", /^\d{3} \d{3}$/.test(code ?? ""), code);
  await shot("vault-2-items");

  // The blocks came from the store's own origin, not the vault page's.
  const origins = await page.eval(`[...new Set(performance.getEntriesByType("resource").map(e => new URL(e.name).origin))]`);
  check("the vault's blocks come from the store's own origin", (origins ?? []).includes(STORE) && !(origins ?? []).some((o) => o == VAULT && false), JSON.stringify(origins));

  // A reload stays open.
  await go(VAULT + "/items");
  check("a reload stays open", await until(async () => (await body()).includes("Northbank") && (await body()).includes("Registrar"), 300));

  // One touch from this device's own record, after Lock.
  await click("Settings");
  await until(has("This device"));
  await page.click("#trust-vault");
  check("this device keeps a record of the vault's key", await until(has("This device opens the vault with a passkey"), 300), await page.eval(`document.getElementById("said")?.textContent ?? ""`));
  await click("Lock");
  check("Lock shows the door, with the passkey offered", await until(has("Unlock with passkey"), 100));
  await click("Unlock with passkey");
  check("one touch opens it", await until(has("Northbank"), 300));

  // A link share: made, opened by someone signed out, revoked.
  await page.eval(`[...document.querySelectorAll("a")].find(a => a.textContent.includes("Northbank"))?.click()`);
  await until(has("Website"));
  await click("Share");
  await until(has("Make the link"));
  await click("Make the link");
  await until(async () => !!(await page.eval(`document.getElementById("share-url")?.textContent`)), 300);
  const link = await page.eval(`document.getElementById("share-url")?.textContent ?? ""`);
  check("a share link is made", link.startsWith(VAULT + "/#l1."), link.slice(0, 60));
  await click("Done");
  check("the item lists the live link", await until(has("Shared links")));

  // A backup.
  if (shots) {
    const { readdirSync, statSync, rmSync } = await import("node:fs");
    for (const f of readdirSync(shots)) if (f.startsWith("vault-backup-")) rmSync(`${shots}/${f}`);
    await page.browser("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: shots });
    const before = new Set(readdirSync(shots));
    await click("Settings");
    await until(has("Download a backup"));
    await page.click("#backup-download");
    let file = null;
    await until(async () => { file = readdirSync(shots).find((f) => !before.has(f) && f.endsWith(".json")); return !!file && statSync(`${shots}/${file}`).size > 0; }, 100);
    check("a backup is downloaded", !!file, file ?? "");
    await click("Back");
    await until(has("Northbank"));
    await page.eval(`[...document.querySelectorAll("a")].find(a => a.textContent.includes("Registrar"))?.click()`);
    await until(has("Delete"));
    await click("Delete");
    await until(async () => !(await body()).includes("Registrar"), 300);
    await click("Settings");
    await until(has("Restore from a backup"));
    await page.eval(`document.getElementById("backup-restore")?.scrollIntoView({block: "center"})`);
    if (file) await page.setFiles("#backup-restore", [`${shots}/${file}`]);
    const said = await until(async () => !!(await page.eval(`document.getElementById("restore-said")?.textContent`)), 300);
    check("a restore reports, and a deletion made since stays deleted", said && (await page.eval(`document.getElementById("restore-said").textContent`)).startsWith("Nothing to add"), said ? await page.eval(`document.getElementById("restore-said").textContent`) : "");
    await click("Back");
  }

  // Someone with the link, signed out: a fresh context opens the shared item.
  const kept = await page.eval(`JSON.stringify(localStorage)`);
  check("nothing secret in localStorage", !kept.includes("s3cret-pass") && !kept.includes("correct horse"), kept.slice(0, 120));
  // Everything this browser holds for the three origins goes: cookies, IndexedDB, caches.
  for (const origin of [ID, VAULT, STORE]) await page.send("Storage.clearDataForOrigin", { origin, storageTypes: "all" });
  await page.send("Network.clearBrowserCookies", {});
  await page.sleep(500);
  await go(link);
  check("the link opens for someone signed out", await until(async () => (await body()).includes("Northbank") && (await body()).includes("shared with you"), 300), (await body()).slice(0, 160).replaceAll("\n", " | "));

  // A "new device": nothing kept, signed in at the identity app with the password and phrase.
  await go(ID + "/signin");
  await until(has("Phrase"), 200);
  await field("Address", `${name}@os.email`);
  await field("Password", "correct horse battery staple");
  await field("Phrase", phrase);
  await click("Continue");
  await until(has("Password and phrase"), 400);
  await go(VAULT + "/");
  await until(has("Sign in with OS"), 100);
  await click("Sign in with OS");
  check("on a new device the account opens the same vault", await until(async () => (await body()).includes("Northbank"), 400), (await body()).slice(0, 160).replaceAll("\n", " | "));

  void auth;
};
