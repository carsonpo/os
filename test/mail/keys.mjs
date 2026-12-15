// Keyboard shortcuts in mail, in headless Chrome, with real key events: moving with j/k, opening
// and going back, archiving (and the reader going on to the next), undo, selecting with x and
// shift+j, starring and the Starred view, g-sequences, moving to a new folder with v, trash, the
// help and the command palette, compose, reply, search, read/unread.
//   servers as test/mail/sync.mjs;  node ~/mote/tests/real.mjs http://localhost:4877/signup test/mail/keys.mjs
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
  const subjects = async () => (await ev(`[...document.querySelectorAll(".subject")].map(e => e.textContent)`)) ?? [];
  const reload = async () => { await ev(`location.href = ${JSON.stringify(MAIL + "/")}`); await page.sleep(800); };

  await page.size(1280, 860);
  await page.send("WebAuthn.enable", {});
  await page.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } });
  const name = `key${Date.now().toString(36).slice(-6)}`;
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
  for (const s of ["One", "Two", "Three", "Four", "Five"]) { await post(address, s, `Message ${s}.`); await page.sleep(300); }
  await until(async () => (await subjects()).length == 5, 300);

  const KEYS = { enter: ["Enter", "Enter", 13, "\r"], escape: ["Escape", "Escape", 27, ""], "#": ["#", "Digit3", 51, "#"], "!": ["!", "Digit1", 49, "!"], "?": ["?", "Slash", 191, "?"], "/": ["/", "Slash", 191, "/"] };
  const press = async (k, mods = {}) => {
    const [key, code, kc, text] = KEYS[k] ?? [k.length == 1 && mods.shift ? k.toUpperCase() : k, `Key${k.toUpperCase()}`, k.toUpperCase().charCodeAt(0), k.length == 1 ? (mods.shift ? k.toUpperCase() : k) : ""];
    const modifiers = (mods.alt ? 1 : 0) | (mods.ctrl ? 2 : 0) | (mods.meta ? 4 : 0) | (mods.shift ? 8 : 0);
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: kc, modifiers, text: mods.meta || mods.ctrl ? "" : text });
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: kc, modifiers });
    await page.sleep(250);
  };
  const cursorSubject = async () => (await ev(`document.querySelector(".msg.cursor .subject")?.textContent ?? ""`)) ?? "";
  const readerSubject = () => text("reader-subject");
  const mod = { meta: true };
  await ev(`document.activeElement?.blur()`);

  // Moving and opening.
  check("the cursor starts on the newest", await until(async () => (await cursorSubject()) == "Five", 50), await cursorSubject());
  await press("j"); await press("j");
  check("j moves down", (await cursorSubject()) == "Three", await cursorSubject());
  await press("k");
  check("k moves up", (await cursorSubject()) == "Four", await cursorSubject());
  await press("enter");
  check("enter opens it", await until(async () => (await readerSubject()) == "Four", 50), await readerSubject());
  await press("j");
  check("j in the reader opens the next", await until(async () => (await readerSubject()) == "Three", 50), await readerSubject());

  // Archive, the reader goes on; undo.
  await press("e");
  check("e archives, and the reader goes on to the next", await until(async () => (await readerSubject()) == "Two" && !(await subjects()).includes("Three"), 100), `${await readerSubject()} ${JSON.stringify(await subjects())}`);
  check("it says so, with undo", (await text("undo-toast")).startsWith("Archived 1 conversation"), await text("undo-toast"));
  await press("z");
  check("z puts it back", await until(async () => (await subjects()).includes("Three"), 100), JSON.stringify(await subjects()));
  await press("escape");
  check("escape goes back to the list", await until(async () => (await readerSubject()) == "" && (await cursorSubject()) == "Two", 50), await cursorSubject());

  // Select two and archive both.
  await press("x"); await press("j", { shift: true });
  check("x and shift+j select two", await until(async () => (await text("list-count")) == "2 selected", 50), await text("list-count"));
  await press("e");
  check("e archives both", await until(async () => { const s = await subjects(); return !s.includes("Two") && !s.includes("One") && s.length == 3; }, 100), JSON.stringify(await subjects()));
  await press("g"); await press("e");
  check("g e goes to Archive, where they are", await until(async () => JSON.stringify((await subjects()).sort()) == JSON.stringify(["One", "Two"]), 100), JSON.stringify(await subjects()));
  await press("e");
  check("e in Archive sends one back to the inbox", await until(async () => (await subjects()).length == 1, 100), JSON.stringify(await subjects()));
  await press("g"); await press("i");
  check("g i is the inbox again", await until(async () => (await subjects()).length == 4, 100), JSON.stringify(await subjects()));

  // Star, and the Starred view.
  await press("s");
  const starred = await cursorSubject();
  await press("g"); await press("s");
  check("s stars; g s shows Starred", await until(async () => JSON.stringify(await subjects()) == JSON.stringify([starred]), 100), `${starred} ${JSON.stringify(await subjects())}`);
  await press("g"); await press("i");
  await until(async () => (await subjects()).length == 4, 100);

  // Move to a new folder with v.
  await press("v");
  check("v asks where", await until(async () => !!(await ev(`!!document.querySelector("#move-field")`)), 50));
  await set("#move-field", "Receipts");
  await page.sleep(200);
  check("a new name offers a new folder", ((await ev(`[...document.querySelectorAll(".move-choice")].map(e => e.textContent.trim())`)) ?? []).includes("New folder “Receipts”"));
  await press("enter");
  check("enter moves it there, and the folder is made", await until(async () => (await subjects()).length == 3 && (await body()).includes("Receipts"), 100), JSON.stringify(await subjects()));

  // Trash.
  const doomed = await cursorSubject();
  await press("#", { shift: true });
  check("# trashes", await until(async () => !(await subjects()).includes(doomed) && (await subjects()).length == 2, 100), JSON.stringify(await subjects()));

  // Read and unread.
  await press("enter");
  await until(async () => (await readerSubject()) != "", 50);
  await press("escape");
  await until(async () => (await readerSubject()) == "", 50);
  const unreadBefore = await text("list-count");
  await press("u");
  check("u marks unread", await until(async () => (await text("list-count")) != unreadBefore, 50), `${unreadBefore} → ${await text("list-count")}`);

  // Help, palette, compose, reply, search.
  await press("?", { shift: true });
  check("? shows the shortcuts", await until(async () => !!(await ev(`document.querySelector("#shortcut-help")?.offsetParent`)), 50));
  await press("escape");
  await press("k", mod);
  check("⌘K opens the commands", await until(async () => !!(await ev(`document.querySelector("#palette-field")?.offsetParent`)), 50));
  await set("#palette-field", "sent");
  await page.sleep(150);
  await press("enter");
  check("typing and enter runs one (Go to Sent)", await until(async () => (await body()).includes("Sent\n") || (await ev(`document.querySelector(".msg") == null`)), 50));
  await press("g"); await press("i");
  await until(async () => (await subjects()).length == 2, 100);
  await press("c");
  check("c opens a new message", await until(async () => !!(await ev(`document.querySelector("#compose-to")?.offsetParent`)), 50));
  await press("escape");
  await until(async () => !(await ev(`document.querySelector("#compose-to")?.offsetParent`)), 50);
  await ev(`document.activeElement?.blur()`);
  await press("r");
  check("r replies to the message under the cursor", await until(async () => ((await ev(`document.querySelector('input[aria-label="Subject"]')?.value`)) ?? "").startsWith("Re: "), 50), await ev(`document.querySelector('input[aria-label="Subject"]')?.value`));
  await press("escape");
  await until(async () => !(await ev(`document.querySelector("#compose-to")?.offsetParent`)), 50);
  await ev(`document.activeElement?.blur()`);
  await press("/");
  check("/ puts the keyboard in search", await until(async () => (await ev(`document.activeElement?.id`)) == "search-field", 50), await ev(`document.activeElement?.id`));
};
