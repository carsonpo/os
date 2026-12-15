// The messenger in headless Chrome (PLAN.md §24.5.8b step 23): two people, each in a browser of
// their own with a passkey of their own, sign up; Ada starts a conversation with Bo's address and
// writes; Bo signs in, finds it, reads it and answers; Ada sees the answer; each sees the other's
// key fingerprint to compare; a reload keeps it all.
//   sh test/dev/up.sh id messenger
//   node ~/mote/tests/real.mjs http://localhost:4877/signup test/messenger/flows.mjs
const ID = process.env.ID_ORIGIN ?? "http://localhost:4877", MSG = process.env.MESSENGER_ORIGIN ?? "http://localhost:4897";

const helpers = (page) => {
  const ev = async (js) => { for (let i = 0; i < 20; i++) { try { return await page.eval(js); } catch { await page.sleep(100); } } return null; };
  const body = async () => (await ev(`document.body?.innerText ?? ""`)) ?? "";
  const until = async (fn, n = 100) => { for (let i = 0; i < n; i++) { if (await fn()) return true; await page.sleep(100); } return false; };
  const has = (t) => async () => (await body()).includes(t);
  const click = (t) => ev(`(() => { const b = [...document.querySelectorAll("button, a, label")].find(e => e.textContent.trim() == ${JSON.stringify(t)} || e.getAttribute("aria-label") == ${JSON.stringify(t)}); if (!b) return false; b.click(); return true })()`);
  const set = (sel, v) => ev(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); if (!i) return false; i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event("input", {bubbles: true})); return true })()`);
  const tick = (t) => ev(`(() => { const e = [...document.querySelectorAll("label, span, div")].find(e => e.childElementCount <= 1 && e.textContent.trim() == ${JSON.stringify(t)}); if (!e) return false; (e.closest("label") ?? e).click(); return true })()`);
  const go = async (url) => { await ev(`location.href = ${JSON.stringify(url)}`); await page.sleep(800); };
  const msgs = async () => (await ev(`[...document.querySelectorAll(".msg")].map(e => (e.classList.contains("mine") ? "me: " : "them: ") + e.innerText.replaceAll("\\n", " ").trim()).join(" || ")`)) ?? "";
  return { ev, body, until, has, click, set, tick, go, msgs };
};

const signUp = async (page, h, name) => {
  await page.send("WebAuthn.enable", {});
  await page.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } });
  await h.until(h.has("Choose your address"), 150);
  await h.set('input[aria-label="Name"]', name);
  await h.until(h.has("Available"), 100);
  await h.click("Continue");
  await h.until(h.has("Choose a password"));
  await h.set('input[type="password"]', "correct horse battery staple");
  await h.click("Continue");
  await h.until(async () => ((await h.ev(`document.getElementById("phrase")?.textContent ?? ""`)) ?? "").split(" ").length == 12, 100);
  await h.click("Continue");
  await h.until(h.has("Add passkeys"), 400);
  await h.click("Add");
  await h.until(h.has("This device"), 400);
  await h.click("Continue");
  await h.until(h.has("Save your Emergency Kit"));
  await h.tick("I've stored it somewhere safe");
  await page.sleep(100);
  await h.click("Finish");
  return h.until(h.has("Password and phrase"), 300);
};

const open = async (page, h) => {
  await h.go(MSG + "/");
  await h.until(async () => (await h.body()).includes("Sign in with OS") || !!(await h.ev(`document.getElementById("convs") ? 1 : 0`)), 150);
  await h.click("Sign in with OS");
  return h.until(async () => !!(await h.ev(`document.getElementById("convs") ? 1 : 0`)), 300);
};

const say = async (h, text) => {
  await h.set("#composer textarea", text);
  await h.ev(`new Promise(r => setTimeout(r, 100))`);
  await h.ev(`document.querySelector('#composer [aria-label="Send"]').click()`);
};

export default async (page) => {
  const out = [];
  const check = (what, ok, seen = "") => out.push(`${ok ? "pass" : "FAIL"}  ${what}${seen === "" ? "" : ` (${seen})`}`);
  try {
    const a = helpers(page);
    const stamp = Date.now().toString(36).slice(-5);
    const ada = `ada${stamp}`, bo = `bo${stamp}`;
    check("Ada signs up", await signUp(page, a, ada));
    const other = await page.another(ID + "/signup");
    const b = helpers(other);
    check("Bo signs up, in a browser of his own", await signUp(other, b, bo));

    check("Ada opens the messenger with her account", await open(page, a), (await a.body()).slice(0, 100).replaceAll("\n", " | "));
    await a.go(MSG + "/m/new");
    await a.until(a.has("Who to write to"), 100);
    await a.set('input[placeholder="name@os.email"]', `${bo}@os.email`);
    await a.ev(`document.getElementById("start").click()`);
    check("she starts a conversation with Bo's address", await a.until(async () => (await a.ev(`document.getElementById("title")?.textContent ?? ""`)) == `${bo}@os.email`, 200), `${await a.ev(`document.getElementById("title")?.textContent ?? ""`)} ${await a.ev(`document.getElementById("said")?.textContent ?? ""`)}`);
    await say(a, "Lunch on Thursday?");
    check("and writes", await a.until(async () => (await a.msgs()).includes("me: Lunch on Thursday?"), 200), await a.msgs());

    check("Bo opens the messenger", await open(other, b));
    check("and the conversation is there, from Ada", await b.until(async () => (await b.body()).includes(`${ada}@os.email`), 200), (await b.body()).slice(0, 120).replaceAll("\n", " | "));
    await b.ev(`[...document.querySelectorAll("#convs a")].find(e => e.textContent.includes(${JSON.stringify(ada)}))?.click()`);
    check("he reads her message, signed by her", await b.until(async () => (await b.msgs()).includes("them: " + `${ada}@os.email`) && (await b.msgs()).includes("Lunch on Thursday?"), 200), await b.msgs());
    await say(b, "Yes, at noon.");
    check("and answers", await b.until(async () => (await b.msgs()).includes("me: Yes, at noon."), 200), await b.msgs());
    check("Ada sees the answer, in order", await a.until(async () => /Lunch on Thursday\?.*\|\| them: .*Yes, at noon\./.test(await a.msgs()), 300), await a.msgs());

    await a.click("Not yet verified");
    const fps = await a.ev(`[...document.querySelectorAll("#keys [font-family], #keys div")].map(e => e.textContent).join(" | ")`);
    check("each person's key fingerprint is there to compare", await a.until(async () => ((await a.ev(`document.getElementById("keys")?.innerText ?? ""`)) ?? "").includes(`${bo}@os.email`) && !((await a.ev(`document.getElementById("keys")?.innerText ?? ""`)) ?? "").includes("…"), 100), (await a.ev(`document.getElementById("keys")?.innerText ?? ""`) ?? "").slice(0, 160).replaceAll("\n", " | "));
    void fps;

    await page.reload?.();
    await page.sleep(800);
    check("a reload keeps the conversation", await a.until(async () => (await a.msgs()).includes("Yes, at noon."), 300), await a.msgs());
    const kept = await a.ev(`JSON.stringify(localStorage)`);
    check("nothing of it in localStorage", !(kept ?? "").includes("Lunch") && !(kept ?? "").includes("noon"), (kept ?? "").slice(0, 80));
  } catch (e) {
    out.push(`FAIL  threw: ${e.message}`);
  }
  return out;
};
