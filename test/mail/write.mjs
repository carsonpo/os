// Writing mail (phase 3 step 7) in headless Chrome, two people in two browsers: Ada writes to Bea
// (an OS address: sealed in Ada's page to Bea's keys), Bea's page opens it as end-to-end
// encrypted, Ada's own copy is in Sent, Bea replies; and a new account's outside mail to a
// stranger is refused with the reason said.
//   servers as test/mail/sync.mjs, mail with OPERATOR_PK and CARRIER_BACKEND
//   node ~/mote/tests/real.mjs http://localhost:4877/signup test/mail/write.mjs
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

const tools = (page) => {
  const ev = async (js) => { for (let i = 0; i < 20; i++) { try { return await page.eval(js); } catch { await page.sleep(100); } } return null; };
  const body = async () => (await ev(`document.body?.innerText ?? ""`)) ?? "";
  const until = async (fn, n = 100) => { for (let i = 0; i < n; i++) { if (await fn()) return true; await page.sleep(100); } return false; };
  const has = (t) => async () => (await body()).includes(t);
  const set = (sel, v) => ev(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); if (!i) return false; i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event("input", {bubbles: true})); return true })()`);
  const click = (t) => ev(`(() => { const b = [...document.querySelectorAll("button, a, label")].filter(e => e.textContent.trim() == ${JSON.stringify(t)} || e.getAttribute("aria-label") == ${JSON.stringify(t)})[0]; if (!b) return false; b.click(); return true })()`);
  const tick = (t) => ev(`(() => { const e = [...document.querySelectorAll("label, span, div")].find(e => e.childElementCount <= 1 && e.textContent.trim() == ${JSON.stringify(t)}); if (!e) return false; (e.closest("label") ?? e).click(); return true })()`);
  const text = async (id) => (await ev(`document.getElementById(${JSON.stringify(id)})?.textContent ?? ""`)) ?? "";
  // An account, made at the identity app, and mail signed in to through it.
  const account = async (name) => {
    await page.send("WebAuthn.enable", {});
    await page.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } });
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
    await ev(`location.href = ${JSON.stringify(MAIL + "/")}`);
    await page.sleep(500);
    await until(async () => (await body()).includes("Sign in with OS") || (await body()).includes("Journal"), 100);
    await click("Sign in with OS");
    await until(async () => (await body()).includes("Unlock with passkey") || (await body()).includes("Journal"), 200);
    await click("Unlock with passkey");
    return until(has("Journal"), 300);
  };
  // A message written and sent: the body typed into the richtext editor as a person would.
  const write = async (to, subject, words) => {
    await click("New message");
    await until(has("New message"), 50);
    await set('input[aria-label="To"]', to);
    await set('input[aria-label="Subject"]', subject);
    await ev(`(() => { const e = document.querySelector('[aria-label="Message"] [contenteditable], [contenteditable][aria-label="Message"], [contenteditable]'); e?.focus(); return !!e })()`);
    await page.send("Input.insertText", { text: words });
  };
  return { ev, body, until, has, set, click, text, account, write };
};

const run = async (page, out) => {
  const check = (what, ok, extra = "") => { const line = `${ok ? "pass" : "FAIL"}  ${what}${extra ? ` (${extra})` : ""}`; out.push(line); console.error(line); };
  const stamp = Date.now().toString(36).slice(-5);
  const ada = `ada${stamp}`, bea = `bea${stamp}`;
  await page.size(1280, 860);
  const a = tools(page);
  check("Ada's account and mail", await a.account(ada));
  const other = await page.another("http://localhost:4877/signup");
  await other.size(1280, 860);
  const b = tools(other);
  check("Bea's account and mail, in a browser of her own", await b.account(bea));

  // Ada writes to Bea.
  await a.write(`${bea}@os.email`, "Lunch on Thursday?", "Shall we try the new place on Fifth?");
  check("the footer says every copy is encrypted", await a.until(async () => (await a.text("compose-footer")) == "Encrypted for every recipient", 100), await a.text("compose-footer"));
  if (process.env.SHOTS) await page.shot(`${process.env.SHOTS}/mail-compose.png`);
  await a.click("Send");
  check("the window closes once sent", await a.until(async () => !(await a.body()).includes("Encrypted for every recipient"), 200), await a.text("compose-said"));
  await a.ev(`[...document.querySelectorAll("button")].find(b => !b.getAttribute("aria-label") && b.textContent.trim().startsWith("Sent")).click()`);
  check("Ada's own copy is in Sent", await a.until(a.has("Lunch on Thursday?"), 200));

  // Bea's page: it arrives, sealed in Ada's.
  check("it reaches Bea by itself", await b.until(b.has("Lunch on Thursday?"), 300));
  await b.ev(`document.querySelector(".msg").click()`);
  check("Bea's page opens it as end-to-end encrypted", await b.until(async () => (await b.text("how-it-came")).includes("End-to-end encrypted"), 200), await b.text("how-it-came"));
  check("with what Ada wrote", await b.until(async () => ((await b.ev(`document.querySelector("iframe")?.contentDocument?.body?.innerText ?? ""`)) ?? "").includes("the new place on Fifth"), 200));
  // Bea replies.
  await b.click("Reply");
  await b.until(b.has("New message"), 50);
  check("the reply is addressed and titled", (await b.ev(`document.querySelector('input[aria-label="To"]').value`)) == `${ada}@os.email` && (await b.ev(`document.querySelector('input[aria-label="Subject"]').value`)) == "Re: Lunch on Thursday?");
  await b.ev(`(() => { const e = document.querySelector('[contenteditable]'); e?.focus() })()`);
  await other.send("Input.insertText", { text: "Yes! Noon?" });
  await b.until(async () => (await b.text("compose-footer")) == "Encrypted for every recipient", 100);
  await b.click("Send");
  await a.ev(`[...document.querySelectorAll("button")].find(b => !b.getAttribute("aria-label") && b.textContent.trim().startsWith("Inbox")).click()`);
  check("the reply reaches Ada", await a.until(a.has("Re: Lunch on Thursday?"), 300));

  // Outside mail from a new account to a stranger: refused, and why.
  await a.write("someone@stranger.example", "Hello", "Hi there.");
  check("the footer says it goes by standard mail", await a.until(async () => (await a.text("compose-footer")).includes("isn't on OS"), 100), await a.text("compose-footer"));
  await a.click("Send");
  check("a new account's mail to a stranger is refused, and why", await a.until(async () => (await a.text("compose-said")).includes("can only reply"), 200), await a.text("compose-said"));
};
