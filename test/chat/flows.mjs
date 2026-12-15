// Chat in headless Chrome (PLAN.md §24.5.7 step 14): sign up at the identity app; open chat with
// it; set the OpenRouter key (the stand-in's, `test-key`), for other devices too; send and see the
// answer stream; stop one midway and keep what came; retry for a branch; reload and stay in; a
// second browser signed in to the same account sees the conversation and has the key; and the key
// is in no request to our own servers.
//   sh test/dev/up.sh id chat          (chat on 4873, its back end 4874, the stand-in on 4889)
//   node ~/mote/tests/real.mjs http://localhost:4877/signup test/chat/flows.mjs
const ID = "http://localhost:4877", CHAT = "http://localhost:4873", OURS = ["localhost:4873", "localhost:4874", "localhost:4877", "localhost:4878"];

export default async (page) => {
  const out = [];
  const check = (what, ok, seen = "") => out.push(`${ok ? "pass" : "FAIL"}  ${what}${seen === "" ? "" : ` (${seen})`}`);
  try {
    await run(page, out, check);
  } catch (e) {
    out.push(`FAIL  threw: ${e.message}`);
  }
  return out;
};

const helpers = (page) => {
  const ev = async (js) => { for (let i = 0; i < 20; i++) { try { return await page.eval(js); } catch { await page.sleep(100); } } return null; };
  const body = async () => (await ev(`document.body?.innerText ?? ""`)) ?? "";
  const until = async (fn, n = 100) => { for (let i = 0; i < n; i++) { if (await fn()) return true; await page.sleep(100); } return false; };
  const has = (t) => async () => (await body()).includes(t);
  const click = (t) => ev(`(() => { const b = [...document.querySelectorAll("button, a, label")].filter(e => e.textContent.trim() == ${JSON.stringify(t)} || e.getAttribute("aria-label") == ${JSON.stringify(t)} || e.title == ${JSON.stringify(t)})[0]; if (!b) return false; b.click(); return true })()`);
  const set = (sel, v) => ev(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); if (!i) return false; i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event("input", {bubbles: true})); return true })()`);
  const tick = (t) => ev(`(() => { const e = [...document.querySelectorAll("label, span, div")].find(e => e.childElementCount <= 1 && e.textContent.trim() == ${JSON.stringify(t)}); if (!e) return false; (e.closest("label") ?? e).click(); return true })()`);
  const go = async (url) => { await page.send("Page.navigate", { url }); await page.sleep(400); };
  const answers = () => ev(`[...document.querySelectorAll(".msg.assistant")].map(e => e.innerText).join(" || ")`);
  return { ev, body, until, has, click, set, tick, go, answers };
};

// Signed in to chat through the identity app (the account made, or signed in, there already).
const openChat = async (page, h) => {
  await h.go(CHAT + "/");
  const inside = async () => !!(await h.ev(`document.getElementById("convs") ? 1 : 0`));
  await h.until(async () => (await h.body()).includes("Sign in with OS") || (await inside()), 150);
  await h.click("Sign in with OS");
  return h.until(inside, 300);
};

const run = async (page, out, check) => {
  const h = helpers(page);
  const { body, until, has, click, set, tick, go, answers, ev } = h;
  await page.send("Network.enable", {});
  await page.send("WebAuthn.enable", {});
  await page.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } });

  // An account, at the identity app.
  const name = `cht${Date.now().toString(36).slice(-6)}`;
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
  check("an account is made", await until(has("Password and phrase"), 300));

  // Chat, through the identity app.
  check("chat opens with the account", await openChat(page, h), (await body()).slice(0, 120).replaceAll("\n", " | "));
  check("and asks for a key first", (await body()).includes("Add your OpenRouter key"));

  // The key, for other devices too.
  await go(CHAT + "/settings");
  await until(has("OpenRouter key"), 100);
  await set('input[type="password"]', "test-key");
  await tick("Use this key on my other devices");
  await page.sleep(100);
  await ev(`document.getElementById("save-key").click()`);
  check("the key is kept, shown by its last four", await until(has("Key: …-key"), 100), (await body()).match(/Key: [^\n]*/)?.[0] ?? "");

  // A question, answered as it streams.
  await go(CHAT + "/c");
  await until(has("Ask anything"), 100);
  await set("#composer textarea", "hello there, model");
  await page.sleep(100);
  await ev(`document.querySelector('#composer [aria-label="Send"]').click()`);
  const streamed = await until(async () => !!(await ev(`document.getElementById("streaming")?.innerText`)), 100);
  check("the answer shows as it comes", streamed);
  check("and is kept when it ends", await until(async () => (await answers()).includes("You said: hello there, model."), 150), await answers());
  check("the conversation is named from the question", await until(async () => (await ev(`document.getElementById("title")?.textContent`)) == "hello there, model", 50), await ev(`document.getElementById("title")?.textContent`));
  check("its cost is the usage OpenRouter gave", await until(async () => (await ev(`document.getElementById("cost")?.textContent`)) == "$0.0000", 50), await ev(`document.getElementById("cost")?.textContent`));

  // Stopped midway: what came is kept.
  await set("#composer textarea", "slow please");
  await page.sleep(100);
  await ev(`document.querySelector('#composer [aria-label="Send"]').click()`);
  await until(async () => ((await ev(`document.getElementById("streaming")?.innerText`)) ?? "").includes("word3"), 100);
  await ev(`document.querySelector('#composer [aria-label="Stop"]').click()`);
  await until(async () => (await answers()).includes("word0"), 100);
  const kept = await answers();
  check("Stop keeps what came, and no more", kept.includes("word2") && !kept.includes("word200"), kept.slice(-60));
  const seen = await (await fetch("http://localhost:4889/api/v1/_seen")).json();
  check("and the request is let go of", seen.aborted === true, `sent ${seen.sent}`);

  // Retry: a second answer beside the first.
  await page.sleep(300);
  // (The first answer's: the stand-in streams the second, "slow", for forty seconds.)
  await ev(`[...document.querySelectorAll(".msg.assistant")].find(e => e.innerText.includes("You said: hello"))?.querySelector('[aria-label="Retry"]')?.click()`);
  check("retry makes a branch beside it", await until(async () => ((await ev(`[...document.querySelectorAll(".branch")].map(e => e.textContent).join(" ")`)) ?? "").includes("2 of 2"), 400), await ev(`[...document.querySelectorAll(".branch")].map(e => e.textContent).join(" ")`));
  await ev(`[...document.querySelectorAll(".msg.assistant")].find(e => e.innerText.includes("You said: hello"))?.querySelector('[aria-label="Previous"]')?.click()`);
  check("and the first is there to go back to", await until(async () => ((await ev(`[...document.querySelectorAll(".branch")].map(e => e.textContent).join(" ")`)) ?? "").includes("1 of 2"), 100));

  // A reload stays in.
  await page.reload?.();
  await page.sleep(500);
  check("a reload stays in, the conversation there", await until(async () => (await body()).includes("hello there, model") && !!(await ev(`document.getElementById("convs") ? 1 : 0`)), 300), (await body()).slice(0, 100).replaceAll("\n", " | "));

  // The key in no request to our own servers.
  const ours = page.events.filter((e) => e.method == "Network.requestWillBeSent" && OURS.some((o) => e.params.request.url.includes(o)));
  const leaked = ours.filter((e) => JSON.stringify(e.params.request).includes("test-key"));
  const toModel = page.events.filter((e) => e.method == "Network.requestWillBeSent" && e.params.request.url.includes("localhost:4889/api/v1/chat"));
  check("the key is in no request to our servers", ours.length > 5 && leaked.length == 0, `${ours.length} requests, ${leaked.length} with the key`);
  check("and the questions go only to the model's API", toModel.length >= 3 && !ours.some((e) => JSON.stringify(e.params.request).includes("hello there, model")), `${toModel.length} to the model`);

  // A "new device": everything this browser holds for chat and the identity app goes; the
  // account signs in with its password and phrase (its passkey is still this browser's).
  for (const origin of [ID, CHAT]) await page.send("Storage.clearDataForOrigin", { origin, storageTypes: "all" });
  await page.send("Network.clearBrowserCookies", {});
  await page.sleep(300);
  await go(ID + "/signin");
  await until(has("Phrase"), 200);
  const field = (label, v) => ev(`(() => { const l = [...document.querySelectorAll("span, div, label")].find(e => e.childElementCount == 0 && e.textContent.trim() == ${JSON.stringify(label)}); const i = l?.parentElement?.querySelector("input, textarea"); if (!i) return false; i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event("input", {bubbles: true})); return true })()`);
  await field("Address", `${name}@os.email`);
  await field("Password", "correct horse battery staple");
  await field("Phrase", phrase);
  await click("Continue");
  await until(has("Password and phrase"), 400);
  check("on a new device chat opens", await openChat(page, h));
  check("with the conversation", await until(has("hello there, model"), 300), (await body()).slice(0, 100).replaceAll("\n", " | "));
  await go(CHAT + "/settings");
  check("and the key, from the account's other device", await until(has("Key: …-key"), 100), (await body()).match(/Key: [^\n]*/)?.[0] ?? "");
};
