// The identity app's screens in headless Chrome, with virtual authenticators that have the PRF:
// sign up through all five steps (the phrase, two passkeys, the Emergency Kit); a reload stays
// signed in (PROTOCOL §4.2); Lock, then one touch on this trusted device; untrusted, the password
// and phrase; a new device signs in with them (or by scanning the kit); a wrong password and a
// wrong word refused; nothing secret readable in the page's storage.
//   sh test/dev/up.sh id;  SHOTS=<folder> node ~/mote/tests/real.mjs http://localhost:4877/signup test/id/flows.mjs
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";

// Two words of a phrase swapped so that BIP39's checksum no longer holds (none if no swap does).
const bip39Swap = (w) => {
  const list = readFileSync(new URL("../vectors/bip39-english.txt", import.meta.url), "utf8").trim().split("\n");
  const holds = (ws) => {
    const bits = ws.map((x) => list.indexOf(x).toString(2).padStart(11, "0")).join("");
    const entropy = Buffer.from(bits.slice(0, 128).match(/.{8}/g).map((b) => parseInt(b, 2)));
    return (createHash("sha256").update(entropy).digest()[0] >> 4) == parseInt(bits.slice(128), 2);
  };
  for (let i = 0; i < w.length; i++) for (let j = i + 1; j < w.length; j++) {
    if (w[i] == w[j]) continue;
    const t = [...w]; [t[i], t[j]] = [t[j], t[i]];
    if (!holds(t)) return t;
  }
  return null;
};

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
  const shot = async (name) => { if (shots) await page.shot(`${shots}/id-${name}.png`); };
  const ask = async (method, params) => { const a = await page.send(method, params); if (a.error) throw Error(`${method}: ${a.error.message}`); return a.result; };
  const body = () => page.eval(`document.body?.innerText ?? ""`);
  const until = async (fn, n = 100) => { for (let i = 0; i < n; i++) { if (await fn()) return true; await page.sleep(50); } return false; };
  const has = (t) => async () => (await body()).includes(t);
  const set = (selector, v) => page.eval(`(() => { const i = document.querySelector(${JSON.stringify(selector)}); if (!i) return false; i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event("input", {bubbles: true})); return true })()`);
  const field = async (label, v) => {
    const ok = await page.eval(`(() => { const l = [...document.querySelectorAll("span, div, label")].find(e => e.childElementCount == 0 && e.textContent.trim() == ${JSON.stringify(label)}); const i = l?.parentElement?.querySelector("input"); if (!i) return false; i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event("input", {bubbles: true})); return true })()`);
    if (!ok) out.push(`FAIL  no field "${label}" on: ${(await body()).slice(0, 200).replaceAll("\n", " | ")}`);
  };
  const click = (text, nth = 0) => page.eval(`(() => { const b = [...document.querySelectorAll("button, a, label")].filter(e => e.textContent.trim() == ${JSON.stringify(text)})[${nth}]; if (!b) return false; b.click(); return true })()`);
  const tick = (text) => page.eval(`(() => { const e = [...document.querySelectorAll("label, span, div")].find(e => e.childElementCount <= 1 && e.textContent.trim() == ${JSON.stringify(text)}); if (!e) return false; (e.closest("label") ?? e).click(); return true })()`);
  const check = (what, ok, extra = "") => out.push(`${ok ? "pass" : "FAIL"}  ${what}${extra ? ` (${extra})` : ""}`);
  const said = async () => (await page.eval(`document.getElementById("said")?.textContent ?? ""`)) || "";

  if (process.env.PHONE) await page.size(390, 844, { touch: true }); else await page.size(1280, 820);
  await page.send("WebAuthn.enable", {});
  const platform = (await ask("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } })).authenticatorId;
  if (/error\[H\d+\]/.test(await body())) { out.push("FAIL  the page shows a compile error: " + (await body()).slice(0, 200)); return; }

  // Everything the page keeps in IndexedDB, as text (to search for secrets).
  const idb = () => page.eval(`(async () => { const out = []; for (const info of await indexedDB.databases()) { const db = await new Promise((r, j) => { const o = indexedDB.open(info.name); o.onsuccess = () => r(o.result); o.onerror = j; }); for (const store of db.objectStoreNames) { const all = await new Promise((r) => { const q = db.transaction(store).objectStore(store).getAll(); q.onsuccess = () => r(q.result); q.onerror = () => r([]); }); out.push(JSON.stringify(all, (k, v) => v instanceof CryptoKey ? "[CryptoKey]" : v)); } db.close(); } return out.join("\\n"); })()`);

  // 1. The address.
  const name = `ada${Date.now().toString(36).slice(-6)}`;
  await until(has("Choose your address"));
  await shot("1-address");
  await set('input[aria-label="Name"]', name);
  check("the name is said to be available as it is typed", await until(has("Available"), 100));
  await set('input[aria-label="Name"]', "postmaster");
  check("a reserved name is not", await until(has("Taken, or not allowed"), 100));
  await set('input[aria-label="Name"]', name);
  await until(has("Available"), 100);
  await click("Continue");
  // 2. The password.
  await until(has("Choose a password"));
  await set('input[type="password"]', "correct horse battery staple");
  await click("Continue");
  // 3. The phrase: twelve words, numbered.
  check("the phrase is shown as twelve words", await until(async () => ((await page.eval(`document.getElementById("phrase")?.textContent ?? ""`)) ?? "").split(" ").length == 12, 100));
  const phrase = await page.eval(`document.getElementById("phrase").textContent`);
  const grid = await page.eval(`document.getElementById("phrase-words")?.innerText ?? ""`);
  check("numbered one to twelve", grid.includes("12") && grid.includes(phrase.split(" ")[11]));
  check("no OS1- key anywhere", !(await body()).includes("OS1-"));
  await shot("3-phrase");
  await click("Continue");
  check("the keys are worked out and the passkey step follows", await until(has("Add passkeys"), 400));
  // 4. Two passkeys: this device's, then a security key.
  await click("Add");
  check("the first passkey makes the account", await until(has("This device"), 400), await said());
  const usb = (await ask("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "usb", hasResidentKey: false, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } })).authenticatorId;
  await click("Add");
  check("a second passkey is added on another authenticator", await until(async () => !(await body()).includes("Recommended"), 400), await said());
  await shot("4-passkeys");
  // (Chrome's virtual authenticators answer from the one added last, where a real browser would
  // ask the person: with the second passkey proven, the security key is taken away, and this
  // device's own passkey answers from here on.)
  await ask("WebAuthn.removeVirtualAuthenticator", { authenticatorId: usb });
  await click("Continue");
  // 5. The Emergency Kit.
  await until(has("Save your Emergency Kit"));
  if (shots) {
    for (const f of readdirSync(shots)) if (f.startsWith("OS Emergency Kit")) rmSync(`${shots}/${f}`);
    await page.browser("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: shots });
    await page.click("#save-kit");
    let file = null;
    await until(async () => { file = readdirSync(shots).find((f) => f.startsWith("OS Emergency Kit") && f.endsWith(".pdf")); return !!file; }, 200);
    const pdf = file ? readFileSync(`${shots}/${file}`) : Buffer.alloc(0);
    check("the kit is saved as a PDF", pdf.subarray(0, 5).toString() == "%PDF-", file ?? "");
  }
  await click("Finish");
  check("Finish waits for the box to be ticked", (await body()).includes("Save your Emergency Kit"));
  await tick("I've stored it somewhere safe");
  await page.sleep(100);
  await click("Finish");
  check("signed in to the account page", await until(has("Signed in. Your keys"), 200));
  await shot("6-account");

  // A reload stays signed in: no passkey, no password.
  await page.eval(`location.reload()`);
  await page.sleep(500);
  check("a reload stays signed in, with nothing asked", await until(has("Signed in. Your keys"), 200) && !(await body()).includes("Unlock with passkey"), (await body()).slice(0, 160).replaceAll("\n", " | "));
  const stored = await idb();
  check("what the device keeps holds no word of the phrase and no password", phrase.split(" ").filter((w) => w.length > 4).every((w) => !stored.includes(` ${w} `) && !stored.includes(`"${w}`)) && !stored.includes("correct horse") && stored.includes("[CryptoKey]"), `${stored.length} characters kept`);

  // Lock: the trusted device asks for one touch.
  await page.click("#lock");
  check("Lock asks again, for a passkey only", await until(has("Unlock with passkey"), 200) && !(await page.eval(`!!document.querySelector("input[type=password]")`)));
  await click("Unlock with passkey");
  check("one touch unlocks it", await until(has("Signed in. Your keys"), 400), await said());
  await page.eval(`location.reload()`);
  await page.sleep(500);
  check("and a reload after it stays in", await until(has("Signed in. Your keys"), 200));

  // Untrusted and locked: a reload asks for everything.
  check("the account page says the device is trusted", (await body()).includes("A passkey alone unlocks it"));
  await click("Untrust");
  await until(async () => !(await body()).includes("A passkey alone unlocks it"), 200);
  await page.click("#lock");
  await page.sleep(300);
  await page.eval(`location.reload()`);
  await page.sleep(500);
  check("untrusted and locked, a reload asks for the password", await until(async () => !!(await page.eval(`!!document.querySelector("input[type=password]")`)), 200));

  // A new device: the address, password and phrase. With KIT_PNG, the address and phrase come
  // from a picture of the kit's QR code (a 300 dpi render of the PDF just saved).
  await until(has("Sign in"));
  await field("Password", "correct horse battery staple");
  let scanned = false;
  if (process.env.KIT_PNG && shots) {
    const { execFileSync } = await import("node:child_process");
    const file = readdirSync(shots).find((f) => f.startsWith("OS Emergency Kit") && f.endsWith(".pdf"));
    const dir = process.env.KIT_PNG.replace(/\/[^/]*$/, "");
    execFileSync("qlmanage", ["-t", "-s", "2400", "-o", dir, `${shots}/${file}`], { stdio: "ignore" });
    execFileSync("mv", [`${dir}/${file}.png`, process.env.KIT_PNG]);
    await page.setFiles("#scan-kit", [process.env.KIT_PNG]);
    scanned = await until(async () => (await page.eval(`[...document.querySelectorAll("input")].map(i => i.value).join(" ")`)).includes(phrase), 200);
    check("scanning the kit fills in the address and the phrase", scanned, await said());
  }
  if (!scanned) {
    await field("Address", `${name}@os.email`);
    await field("Phrase", "  " + phrase.toUpperCase().split(" ").join(" \t  ") + " ");
  }
  await shot("7-signin");
  await click("Continue");
  check("the password, the phrase (any case, any spacing) and a passkey sign in", await until(has("Signed in. Your keys"), 400), await said());
  await page.eval(`location.reload()`);
  await page.sleep(500);
  check("and a reload stays in", await until(has("Signed in. Your keys"), 200));

  // A wrong password: the one sentence. A word off the list, or two swapped: caught first.
  await click("Sign out");
  await until(has("Use password instead"), 200);
  await click("Use password instead");
  await until(has("Phrase"));
  await field("Address", `${name}@os.email`);
  await field("Password", "correct horse battery stapler");
  await field("Phrase", phrase);
  await click("Continue");
  await until(async () => (await said()) != "", 400);
  check("a wrong password is refused with the one sentence", (await said()) == "Couldn't sign in. Check your password and phrase.", await said());
  const w = phrase.split(" ");
  await field("Phrase", [...w.slice(0, 11), "zebrah"].join(" "));
  await click("Continue");
  await page.sleep(200);
  check("a word not on the list is named", (await said()).includes('"zebrah" isn\'t one of the phrase\'s words'), await said());
  // (Twelve words carry a 4-bit checksum, so one swap in sixteen still passes it: the swap tried is
  // one BIP39's checksum catches, worked out here from the published word list.)
  const swapped = bip39Swap(w);
  if (swapped) {
    await field("Phrase", swapped.join(" "));
    await click("Continue");
    await page.sleep(200);
    check("two words swapped are caught by the check", (await said()).includes("check"), await said());
  }
  const kept = await page.eval(`JSON.stringify(localStorage) + JSON.stringify(sessionStorage)`);
  check("nothing secret in localStorage or sessionStorage", !kept.includes("correct horse") && !w.some((x) => x.length > 5 && kept.includes(x)), kept.slice(0, 120));
  void platform; void usb;
};
