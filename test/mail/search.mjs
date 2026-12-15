// Search on the device (phase 3 step 8) in headless Chrome: messages indexed as they are read,
// a word of a body found, a subject found as it is typed, the index sealed in the site's private
// files and back after a reopen without being built again, and its segments merged past twenty.
//   servers as test/mail/sync.mjs;  node ~/mote/tests/real.mjs http://localhost:4877/signup test/mail/search.mjs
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
  const subjects = async () => (await ev(`[...document.querySelectorAll(".subject")].map(e => e.textContent)`)) ?? [];
  const check = (what, ok, extra = "") => { const line = `${ok ? "pass" : "FAIL"}  ${what}${extra ? ` (${extra})` : ""}`; out.push(line); console.error(line); };
  const searchFor = async (q) => { await set('input[placeholder="Search"]', q); await page.sleep(400); return subjects(); };

  await page.size(1280, 860);
  await page.send("WebAuthn.enable", {});
  await page.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } });
  const name = `find${Date.now().toString(36).slice(-6)}`;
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
  const signIn = async () => {
    await ev(`location.href = ${JSON.stringify(MAIL + "/")}`);
    await page.sleep(500);
    await until(async () => (await body()).includes("Sign in with OS") || (await body()).includes("Journal"), 100);
    await click("Sign in with OS");
    await until(async () => (await body()).includes("Unlock with passkey") || (await body()).includes("Journal"), 200);
    await click("Unlock with passkey");
    return until(has("Journal"), 300);
  };
  check("signed in to mail", await signIn());

  await post(address, "Thursday site visit", "Bring the theodolite and two stakes.");
  await post(address, "Invoice for March", "Payment within thirty days, please.");
  await post(address, "Garden plans", "The magnolia goes by the south wall.");
  check("three messages read and indexed", await until(async () => (await text("searchable")).startsWith("3 messages searchable"), 300), await text("searchable"));
  check("a word only in a body finds that message", JSON.stringify(await searchFor("theodolite")) == JSON.stringify(["Thursday site visit"]), JSON.stringify(await subjects()));
  check("a subject is found as it is typed", JSON.stringify(await searchFor("magn")) == JSON.stringify(["Garden plans"]), JSON.stringify(await subjects()));
  check("the count says it was searched here", (await text("list-count")).includes("searched on this device"));
  const files = await ev(`(async () => { const out = []; const walk = async (d) => { for await (const [n, h] of d.entries()) { if (h.kind == "directory") await walk(h); else if (n.includes(".seg.")) out.push(new TextDecoder("latin1").decode(await (await h.getFile()).arrayBuffer())); } }; await walk(await navigator.storage.getDirectory()); return out; })()`);
  check("the index is kept sealed: no word of the mail in it", files?.length > 0 && files.every((f) => !f.includes("theodolite") && !f.includes("magnolia")), `${files?.length ?? 0} segment files`);
  await set('input[placeholder="Search"]', "");

  // Reopened: the index comes back from the cache, not built again.
  const before = await text("searchable");
  check("a reopened page signs in", await signIn());
  check("its index is back as it was", await until(async () => (await text("searchable")) == before, 200), `${await text("searchable")} vs ${before}`);
  check("and finds as before", JSON.stringify(await searchFor("thirty")) == JSON.stringify(["Invoice for March"]), JSON.stringify(await subjects()));
  await set('input[placeholder="Search"]', "");

  // Twenty-two more, one at a time: past twenty segments, they are merged.
  const segsNow = async () => Number(((await text("searchable")).match(/(\d+) segment/) ?? [])[1] ?? 0);
  const seen = [];
  for (let i = 0; i < 22; i++) {
    await post(address, `Note ${i}`, `Note number ${i}, about the walnut cabinet.`);
    await until(async () => (await text("searchable")).startsWith(`${4 + i} messages`), 100);
    seen.push(await segsNow());
  }
  check("twenty-five messages indexed", await until(async () => (await text("searchable")).startsWith("25 messages searchable"), 300), await text("searchable"));
  const segs = Number(((await text("searchable")).match(/(\d+) segment/) ?? [])[1] ?? 99);
  const most = Math.max(...seen);
  check("past twenty segments they were merged into one, then grew again", most >= 20 && seen.some((n, i) => i > 0 && n < seen[i - 1]) && segs <= 20, `segments after each: ${seen.join(" ")}`);
  check("a search over all of it", (await searchFor("walnut")).length == 22, `${(await subjects()).length} found`);
};
