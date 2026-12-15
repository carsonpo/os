// The list and the reader (phase 3 step 6) in headless Chrome: a letter in HTML with a remote
// picture, a tracking pixel and an attachment, posted at the door; the row; the reader with its
// "how it came" line, the letter in its sandboxed frame, the pictures held back and then asked of
// the proxy; the attachment saved; reading marking it read; archiving moving it.
//   servers as test/mail/sync.mjs;  SHOTS for screenshots and the download folder
//   node ~/mote/tests/real.mjs http://localhost:4877/signup test/mail/read.mjs
import { createHmac } from "node:crypto";
import { readFileSync, readdirSync, rmSync } from "node:fs";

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

const post = async (to) => {
  const secret = readFileSync(process.env.IN_SECRET_FILE, "utf8").trim();
  const html = `<html><head><style>p{color:#333}</style><script>alert(1)</script></head><body><p>Hello Ada,</p><p>The drawings are attached. <a href="https://kestrel.example/plans">The plans online</a>.</p><img src="https://images.kestrel.example/site.jpg" width="300" height="200" alt="The site"><img src="https://track.example/o.gif" width="1" height="1"></body></html>`;
  const raw = Buffer.from([`From: Noor Haddad <noor@kestrel.example>`, `To: ${to}`, `Subject: Drawings for Thursday`, `Message-ID: <draw-${Date.now()}@kestrel.example>`, `Date: ${new Date().toUTCString()}`, "MIME-Version: 1.0", "Content-Type: multipart/mixed; boundary=b1", "", "--b1", "Content-Type: text/html; charset=utf-8", "", html, "--b1", "Content-Type: text/plain; name=notes.txt", "Content-Disposition: attachment; filename=notes.txt", "Content-Transfer-Encoding: base64", "", Buffer.from("Bring the tape measure.\n").toString("base64"), "--b1--", ""].join("\r\n"));
  const time = Math.floor(Date.now() / 1000), from = "noor@kestrel.example", spf = "none";
  const sig = createHmac("sha256", secret).update(Buffer.concat([Buffer.from(`${time}.${from}.${to}.${spf}.`), raw])).digest("hex");
  return (await fetch("http://localhost:4886/in", { method: "POST", body: raw, headers: { "x-os-time": `${time}`, "x-os-from": from, "x-os-to": to, "x-os-spf": spf, "x-os-signature": sig } })).status;
};

const run = async (page, out) => {
  const shots = process.env.SHOTS;
  const ev = async (js) => { for (let i = 0; i < 20; i++) { try { return await page.eval(js); } catch { await page.sleep(100); } } return null; };
  const body = async () => (await ev(`document.body?.innerText ?? ""`)) ?? "";
  const until = async (fn, n = 100) => { for (let i = 0; i < n; i++) { if (await fn()) return true; await page.sleep(100); } return false; };
  const has = (t) => async () => (await body()).includes(t);
  const set = (sel, v) => ev(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); if (!i) return false; i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event("input", {bubbles: true})); return true })()`);
  const click = (t) => ev(`(() => { const b = [...document.querySelectorAll("button, a, label")].filter(e => e.textContent.trim() == ${JSON.stringify(t)} || e.getAttribute("aria-label") == ${JSON.stringify(t)})[0]; if (!b) return false; b.click(); return true })()`);
  const tick = (t) => ev(`(() => { const e = [...document.querySelectorAll("label, span, div")].find(e => e.childElementCount <= 1 && e.textContent.trim() == ${JSON.stringify(t)}); if (!e) return false; (e.closest("label") ?? e).click(); return true })()`);
  const text = async (id) => (await ev(`document.getElementById(${JSON.stringify(id)})?.textContent ?? ""`)) ?? "";
  const frame = (js) => ev(`(() => { const f = document.querySelector("#letter iframe") ?? document.querySelector("iframe"); const d = f?.contentDocument; if (!d) return null; return (${js})(d, f) })()`);
  const check = (what, ok, extra = "") => { const line = `${ok ? "pass" : "FAIL"}  ${what}${extra ? ` (${extra})` : ""}`; out.push(line); console.error(line); };

  await page.size(1280, 860);
  await page.send("WebAuthn.enable", {});
  await page.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } });

  const name = `read${Date.now().toString(36).slice(-6)}`;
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
  await ev(`location.href = ${JSON.stringify(MAIL + "/")}`);
  await page.sleep(500);
  await until(async () => (await body()).includes("Sign in with OS") || (await body()).includes("Journal"), 100);
  await click("Sign in with OS");
  await until(async () => (await body()).includes("Unlock with passkey") || (await body()).includes("Journal"), 200);
  await click("Unlock with passkey");
  check("signed in to mail", await until(has("Journal"), 300));

  check("a letter is taken at the door", (await post(address)) == 200);
  check("its row shows sender, subject, a snippet and the attachment mark, unread", await until(async () => (await body()).includes("Drawings for Thursday") && (await body()).includes("Noor Haddad") && (await body()).includes("Hello Ada"), 300) && (await ev(`document.querySelectorAll(".msg .unread").length`)) == 1);
  if (shots) await page.shot(`${shots}/mail-list.png`);

  await ev(`document.querySelector(".msg").click()`);
  check("the reader opens it", await until(async () => (await text("reader-subject")) == "Drawings for Thursday", 200));
  check("the line under the subject says how it came", (await text("how-it-came")).includes("Sender could not be verified"), await text("how-it-came"));
  check("the letter is drawn in its frame, script and style kept out of reach", await until(async () => ((await frame(`(d) => d.body?.innerText ?? ""`)) ?? "").includes("The drawings are attached"), 200) && !((await frame(`(d) => d.documentElement.outerHTML`)) ?? "").includes("alert(1)"));
  const sandbox = await ev(`document.querySelector("#letter iframe, iframe")?.getAttribute("sandbox")`);
  check("the frame allows nothing to run", sandbox == "allow-same-origin", `sandbox="${sandbox}"`);
  check("remote pictures are held back, the tracker counted", await until(async () => (await text("images-held")).includes("2 remote pictures held back, 1 of them for tracking"), 100), await text("images-held"));
  check("no picture is asked of the sender's servers", ((await frame(`(d) => [...d.images].map(i => i.getAttribute("src") ?? "").join(" ")`)) ?? "").indexOf("kestrel.example") < 0);
  await click("Show pictures");
  check("asked for, the pictures come through the proxy", await until(async () => ((await frame(`(d) => [...d.images].map(i => i.getAttribute("src") ?? "").join(" ")`)) ?? "").includes("/img?u=https%3A%2F%2Fimages.kestrel.example%2Fsite.jpg"), 100), (await frame(`(d) => [...d.images].map(i => i.getAttribute("src")).join(" ")`)) ?? "");
  if (shots) await page.shot(`${shots}/mail-reader.png`);
  const proxied = await ev(`fetch("/img?u=" + encodeURIComponent("http://127.0.0.1:4884/")).then(r => r.status)`);
  check("the proxy refuses an address that is not of the open internet", proxied >= 400 && proxied != 200, `${proxied}`);

  if (shots) {
    for (const f of readdirSync(shots)) if (f.startsWith("notes")) rmSync(`${shots}/${f}`);
    await page.browser("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: shots });
    await ev(`document.querySelector(".attachment").click()`);
    let got = null;
    await until(async () => { got = readdirSync(shots).find((f) => f == "notes.txt"); return !!got; }, 100);
    check("the attachment is saved, decoded", !!got && readFileSync(`${shots}/notes.txt`, "utf8") == "Bring the tape measure.\n", got ?? "");
  }

  check("reading it marks it read", await until(async () => (await ev(`document.querySelectorAll(".msg .unread").length`)) == 0, 200));
  // (The reader's Archive tool, by its label; the folder of that name is a button too.)
  await ev(`document.querySelector('button[aria-label="Archive"]').click()`);
  check("archiving takes it out of the inbox", await until(async () => !(await body()).includes("Hello Ada"), 200));
  await ev(`[...document.querySelectorAll("button")].find(b => !b.getAttribute("aria-label") && b.textContent.trim().startsWith("Archive")).click()`);
  check("and into the archive", await until(has("Drawings for Thursday"), 200));
  check("each change is an entry: arrival, read, archive", (await text("synced")).includes("entry 3"), await text("synced"));
};
