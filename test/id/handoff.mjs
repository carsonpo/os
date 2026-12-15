// The hand-off of an app's key (PROTOCOL §4.4) and an app's first sign-in (PLAN.md §4.5), in
// headless Chrome: sign up at the identity app, then have the throwaway "mail" and "chat" apps
// (test/handoff/app.mote) each ask for their key, get it back through the address fragment, and
// sign in with the token it carries. The identity app is unlocked from its kept session, so it
// answers with no touch.
//   identity on 4877 as in test/id/flows.mjs; test/handoff/app.mote as mail on 4883, chat on 4873
//   node ~/mote/tests/real.mjs http://localhost:4877/signup test/id/handoff.mjs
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
  // (Moving between origins swaps the page's process: a question asked in that moment finds no
  // page to answer. It is asked again, for up to two seconds.)
  const ev = async (js) => { for (let i = 0; i < 20; i++) { try { const v = await page.eval(js); return v; } catch { await page.sleep(100); } } return null; };
  const ask = async (method, params) => { const a = await page.send(method, params); if (a.error) throw Error(`${method}: ${a.error.message}`); return a.result; };
  const body = () => ev(`document.body?.innerText ?? ""`);
  const until = async (fn, n = 100) => { for (let i = 0; i < n; i++) { if (await fn()) return true; await page.sleep(50); } return false; };
  const has = (t) => async () => (await body()).includes(t);
  const set = (selector, v) => ev(`(() => { const i = document.querySelector(${JSON.stringify(selector)}); if (!i) return false; i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event("input", {bubbles: true})); return true })()`);
  const click = (text) => ev(`(() => { const b = [...document.querySelectorAll("button, a, label")].filter(e => e.textContent.trim() == ${JSON.stringify(text)})[0]; if (!b) return false; b.click(); return true })()`);
  const tick = (text) => ev(`(() => { const e = [...document.querySelectorAll("label, span, div")].find(e => e.childElementCount <= 1 && e.textContent.trim() == ${JSON.stringify(text)}); if (!e) return false; (e.closest("label") ?? e).click(); return true })()`);
  const text = (id) => ev(`document.getElementById(${JSON.stringify(id)})?.textContent ?? ""`);
  const check = (what, ok, extra = "") => { const line = `${ok ? "pass" : "FAIL"}  ${what}${extra ? ` (${extra})` : ""}`; out.push(line); console.error(line); };
  const goto = async (url) => { await ev(`location.href = ${JSON.stringify(url)}`); await page.sleep(400); };

  await page.size(1280, 820);
  await page.send("WebAuthn.enable", {});
  await ask("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } });

  // An account, made on this (now trusted) device.
  const name = `hand${Date.now().toString(36).slice(-6)}`;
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
  await page.sleep(100);
  await click("Finish");
  check("an account is made", await until(has("Signed in. Your keys"), 200));

  // Mail asks for its key: to the identity app, which is unlocked with one touch, and back.
  const arrive = async (origin, app) => {
    await goto(`${origin}/`);
    await until(async () => (await text("app")) == `app: ${app}`, 200);
    await click("Sign in with OS");
    // The identity app is unlocked from its kept session (PROTOCOL §4.2): it answers at once,
    // with no touch. (Where its server session has gone, it asks for one touch first: under
    // `mote dev` every localhost app shares one cookie jar, so the second app's turn comes here.)
    await until(async () => (await ev("location.origin")) == "http://localhost:4877" || (await text("said")) != "", 100);
    await until(async () => (await body()).includes("Unlock with passkey") || (await ev("location.origin")) == origin, 100);
    if ((await body()).includes("Unlock with passkey")) await click("Unlock with passkey");
    const ok = await until(async () => (await text("said")).startsWith("signed in as"), 300);
    check(`${app}: the key came back and the app signed in`, ok && (await text("said")) == `signed in as ${name}@os.email`, await text("said"));
    const href = await ev(`location.href`);
    check(`${app}: the answer is gone from the address`, href == `${origin}/`, href);
    check(`${app}: the one-time key was deleted`, await ev(`new Promise(r => { const o = indexedDB.open("mote:/"); o.onsuccess = () => { const q = o.result.transaction("kv").objectStore("kv").get("grant"); q.onsuccess = () => r(q.result === undefined) } })`));
    await click("Redeem again");
    await until(async () => (await text("again")) != "", 100);
    check(`${app}: the token is refused a second time`, (await text("again")) == "refused: token", await text("again"));
    return text("key");
  };
  const mailKey = await arrive("http://localhost:4883", "mail");
  // The page before, in the history, is the identity app's, without the request in its address.
  await ev(`history.back()`);
  await page.sleep(600);
  const before = await ev(`location.href`);
  check("the identity app's entry in the history has no fragment", before.startsWith("http://localhost:4877") && !before.includes("#"), before);
  const chatKey = await arrive("http://localhost:4873", "chat");
  check("each app gets a key of its own", mailKey.length == 16 && chatKey.length == 16 && mailKey != chatKey, `${mailKey} ${chatKey}`);
};
