// Conversations in headless Chrome: a reply that names the first by its Message-ID, and one that
// only shares its subject and sender, are one row with a count; the reader shows the three, the
// newest whole and the first a line that opens when pressed; e archives the whole conversation;
// another subject stays its own row.
//   servers as test/mail/sync.mjs;  node ~/mote/tests/real.mjs http://localhost:4877/signup test/mail/threads.mjs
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

const post = async (to, subject, body, from = "noor@kestrel.example", extra = []) => {
  const secret = readFileSync(process.env.IN_SECRET_FILE, "utf8").trim();
  const raw = Buffer.from([`From: Noor Haddad <${from}>`, `To: ${to}`, `Subject: ${subject}`, ...extra, `Date: ${new Date().toUTCString()}`, "Content-Type: text/plain; charset=utf-8", "", body, ""].join("\r\n"));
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
  const subjects = async () => (await ev(`[...document.querySelectorAll(".subject")].map(e => e.textContent)`)) ?? [];
  const reload = async () => { await ev(`location.href = ${JSON.stringify(MAIL + "/")}`); await page.sleep(800); };

  await page.size(1280, 860);
  await page.send("WebAuthn.enable", {});
  await page.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } });
  const name = `thr${Date.now().toString(36).slice(-6)}`;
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
  const id1 = `<a${Date.now()}@kestrel.example>`;
  await post(address, "Lunch on Thursday", "Shall we have lunch on Thursday?", "noor@kestrel.example", [`Message-ID: ${id1}`]);
  await page.sleep(1100);
  await post(address, "Re: Lunch on Thursday", "Or Friday, if that is better.", "noor@kestrel.example", [`Message-ID: <b${Date.now()}@kestrel.example>`, `In-Reply-To: ${id1}`, `References: ${id1}`]);
  await page.sleep(1100);
  await post(address, "RE: lunch on thursday", "One o'clock at the usual place.", "noor@kestrel.example", [`Message-ID: <c${Date.now()}@kestrel.example>`]);
  await page.sleep(1100);
  await post(address, "Site visit", "Bring the theodolite.", "noor@kestrel.example", [`Message-ID: <d${Date.now()}@kestrel.example>`]);
  await until(async () => (await ev(`document.querySelectorAll(".msg").length`)) == 2, 300);
  const KEYS = { enter: ["Enter", "Enter", 13, "\r"], escape: ["Escape", "Escape", 27, ""], "#": ["#", "Digit3", 51, "#"], "!": ["!", "Digit1", 49, "!"], "?": ["?", "Slash", 191, "?"], "/": ["/", "Slash", 191, "/"] };
  const press = async (k, mods = {}) => {
    const [key, code, kc, text] = KEYS[k] ?? [k.length == 1 && mods.shift ? k.toUpperCase() : k, `Key${k.toUpperCase()}`, k.toUpperCase().charCodeAt(0), k.length == 1 ? (mods.shift ? k.toUpperCase() : k) : ""];
    const modifiers = (mods.alt ? 1 : 0) | (mods.ctrl ? 2 : 0) | (mods.meta ? 4 : 0) | (mods.shift ? 8 : 0);
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: kc, modifiers, text: mods.meta || mods.ctrl ? "" : text });
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: kc, modifiers });
    await page.sleep(250);
  };
  const rows = async () => (await ev(`[...document.querySelectorAll(".msg")].map(r => ({subject: r.querySelector(".subject")?.textContent, count: r.querySelector(".count")?.textContent ?? "1"}))`)) ?? [];
  const r1 = await rows();
  check("four messages, two conversations", r1.length == 2, JSON.stringify(r1));
  const lunch = r1.find((r) => /lunch/i.test(r.subject ?? ""));
  check("the lunch conversation counts three (by Message-ID, and by subject)", lunch?.count == "3", JSON.stringify(r1));
  check("its row shows the newest message", lunch?.subject == "RE: lunch on thursday", JSON.stringify(lunch));
  await ev(`[...document.querySelectorAll(".msg")].find(r => /lunch/i.test(r.querySelector(".subject").textContent)).click()`);
  check("the reader shows the three", await until(async () => (await ev(`document.querySelectorAll(".message").length`)) == 3, 100), `${await ev(`document.querySelectorAll(".message").length`)}`);
  check("titled by the first subject", (await text("reader-subject")) == "Lunch on Thursday", await text("reader-subject"));
  const whole = async () => (await ev(`document.querySelectorAll(".message.whole").length`)) ?? 0;
  check("all three whole while they were unread", await until(async () => (await whole()) == 3, 100), `${await whole()}`);
  // Another conversation, then this one again: now read, only the newest is whole.
  await ev(`[...document.querySelectorAll(".msg")].find(r => r.querySelector(".subject").textContent == "Site visit").click()`);
  await until(async () => (await text("reader-subject")) == "Site visit", 100);
  await page.sleep(800);
  await ev(`[...document.querySelectorAll(".msg")].find(r => /lunch/i.test(r.querySelector(".subject").textContent)).click()`);
  await page.sleep(800);
  check("opened again, read: only the newest whole, the others a line", await until(async () => (await whole()) == 1 && (await ev(`document.querySelectorAll(".collapsed").length`)) == 2, 100), `${await whole()}`);
  await ev(`document.querySelector(".collapsed").click()`);
  check("a line opens when pressed", await until(async () => (await whole()) == 2, 100), `${await whole()}`);
  await ev(`document.activeElement?.blur()`);
  await press("e");
  check("e archives the whole conversation", await until(async () => { const r = await rows(); return r.length == 1 && r[0].subject == "Site visit"; }, 100), JSON.stringify(await rows()));
  await press("g"); await press("e");
  check("in Archive it is one row of three", await until(async () => { const r = await rows(); return r.length == 1 && r[0].count == "3"; }, 100), JSON.stringify(await rows()));
};
