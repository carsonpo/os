// PLAN.md §24.5.7 step 11, in headless Chrome: the probe page (test/chat/probe/app.mote) under
// `policy=strict` streams from the OpenRouter stand-in, shows the answer as it comes, stops one
// midway (and the stand-in sees the request go), reports a mid-stream error and a refused key;
// then reaches the real OpenRouter: its model list, and a 401 for a request with no key (no key
// of anyone's is used). Another origin is refused by the page's policy.
//   node test/chat/openrouter-standin.mjs &  mote dev test/chat/probe/app.mote --port 4887
//   node ~/mote/tests/real.mjs http://localhost:4887/ test/chat/probe.mjs
export default async (page) => {
  const out = [];
  const check = (what, ok, seen = "") => out.push(`${ok ? "pass" : "FAIL"}  ${what}${seen === "" ? "" : ` (${seen})`}`);
  const ev = async (js) => { for (let i = 0; i < 20; i++) { try { return await page.eval(js); } catch { await page.sleep(100); } } return null; };
  const until = async (fn, n = 100) => { for (let i = 0; i < n; i++) { if (await fn()) return true; await page.sleep(100); } return false; };
  const txt = (id) => ev(`document.getElementById(${JSON.stringify(id)})?.textContent ?? ""`);
  const set = (id, v) => ev(`(() => { const i = document.getElementById(${JSON.stringify(id)}); if (!i) return false; i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event("input", {bubbles: true})); return true })()`);
  const press = (id) => ev(`document.getElementById(${JSON.stringify(id)})?.click()`);
  const seen = async () => JSON.parse(await (await fetch("http://localhost:4889/api/v1/_seen")).text());
  try {
    await until(async () => (await txt("state")) == "idle");
    // The model list.
    await press("models");
    check("the model list comes back", await until(async () => (await txt("model-list")).includes("openai/gpt-4o-mini")), await txt("model-list"));
    // A whole answer, streamed.
    await set("key", "test-key");
    await set("prompt", "hello there");
    await press("send");
    check("an answer streams in whole", await until(async () => (await txt("finish")) == "stop" && (await txt("state")) == "idle", 100), await txt("reply"));
    check("piece by piece", Number(await txt("pieces")) > 10, await txt("pieces"));
    check("the usage and cost arrive on the last chunk", (await txt("usage")).includes("$0.0000123"), await txt("usage"));
    const s1 = await seen();
    check("the key goes as a bearer, the title as OpenRouter asks", s1.headers.authorization == "Bearer test-key" && s1.headers["x-openrouter-title"] == "OS Chat", `${s1.headers["x-openrouter-title"]}`);
    check("the body says stream", s1.body.stream === true && s1.body.messages[0].content == "hello there");
    // Shown as it comes, and stopped midway.
    await set("prompt", "slow please");
    await press("send");
    await until(async () => Number(await txt("pieces")) >= 3, 100);
    const a = Number(await txt("pieces"));
    await page.sleep(600);
    const b = Number(await txt("pieces"));
    check("the page shows the answer as it comes", b > a && (await txt("state")) == "streaming", `${a} then ${b}`);
    await press("stop");
    check("Stop ends it, keeping what came", await until(async () => (await txt("finish")) == "stopped" && (await txt("state")) == "idle", 50) && (await txt("reply")).startsWith("word0 "), `${await txt("pieces")} pieces`);
    await page.sleep(500);
    const s2 = await seen();
    check("and the request is let go of: the stand-in sees it go", s2.aborted === true && s2.sent < 100, `sent ${s2.sent}, aborted ${s2.aborted}`);
    // A mid-stream error, and a wrong key.
    await set("prompt", "please fail");
    await press("send");
    check("a mid-stream error is told", await until(async () => (await txt("said")).includes("502: The provider went away"), 100) && (await txt("finish")) == "error", await txt("said"));
    await set("key", "wrong");
    await set("prompt", "hi");
    await press("send");
    check("a wrong key is told", await until(async () => (await txt("said")).startsWith("401"), 100), await txt("said"));
    // The real OpenRouter, from a page under policy=strict.
    await set("base", "https://openrouter.ai/api/v1");
    await set("key", "");
    await press("models");
    check("OpenRouter's own model list arrives", await until(async () => (await txt("model-list")).split(" ").length > 100, 100), `${(await txt("model-list")).split(" ").length} models`);
    await press("send");
    check("OpenRouter answers a request with no key with 401", await until(async () => (await txt("said")).startsWith("401"), 100), await txt("said"));
    // The policy.
    const blocked = await ev(`fetch("https://example.com/").then(() => "fetched", (e) => "refused")`);
    check("an origin not in connect= is refused", blocked == "refused", blocked);
  } catch (e) {
    out.push(`FAIL  threw: ${e.message}`);
  }
  return out;
};
