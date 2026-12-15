// An installed app's sign-in (PROTOCOL §4.4 step 5), in headless Chrome. The "app" is a window of
// its own, with storage of its own (as a Safari web app has), whose trip to the identity app is
// answered "204 No Content" so that it stays where it is, as an installed app's window does when
// the system's browser opens the link. The identity app runs in the other window, the "browser",
// which is signed in there; its answer comes back to the vault's origin in that window, which
// holds no key for it and passes it on. The app's window takes it and opens the vault.
//   sh test/dev/up.sh id vault store
//   node ~/mote/tests/real.mjs http://localhost:4877/signup test/vault/relay.mjs
const ID = process.env.ID_ORIGIN ?? "http://localhost:4877", VAULT = process.env.VAULT_ORIGIN ?? "http://localhost:4871";

const helpers = (page) => {
  const ev = async (js) => { for (let i = 0; i < 20; i++) { try { return await page.eval(js); } catch { await page.sleep(100); } } return null; };
  const body = async () => (await ev(`document.body?.innerText ?? ""`)) ?? "";
  const until = async (fn, n = 100) => { for (let i = 0; i < n; i++) { if (await fn()) return true; await page.sleep(100); } return false; };
  const has = (t) => async () => (await body()).includes(t);
  const click = (t) => ev(`(() => { const b = [...document.querySelectorAll("button, a, label")].find(e => e.textContent.trim() == ${JSON.stringify(t)}); if (!b) return false; b.click(); return true })()`);
  return { ev, body, until, has, click };
};

export default async (page) => {
  const out = [];
  const check = (what, ok, seen = "") => out.push(`${ok ? "pass" : "FAIL"}  ${what}${seen === "" ? "" : ` (${seen})`}`);
  try {
    const h = helpers(page);
    const { ev, until, has, click, body } = h;
    await page.send("WebAuthn.enable", {});
    await page.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } });
    const set = (sel, v) => ev(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); if (!i) return false; i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event("input", {bubbles: true})); return true })()`);
    const tick = (t) => ev(`(() => { const e = [...document.querySelectorAll("label, span, div")].find(e => e.childElementCount <= 1 && e.textContent.trim() == ${JSON.stringify(t)}); if (!e) return false; (e.closest("label") ?? e).click(); return true })()`);
    await until(has("Choose your address"));
    await set('input[aria-label="Name"]', `rly${Date.now().toString(36).slice(-6)}`);
    await until(has("Available"), 100);
    await click("Continue");
    await until(has("Choose a password"));
    await set('input[type="password"]', "correct horse battery staple");
    await click("Continue");
    await until(async () => ((await ev(`document.getElementById("phrase")?.textContent ?? ""`)) ?? "").split(" ").length == 12, 100);
    await click("Continue");
    await until(has("Add passkeys"), 400);
    await click("Add");
    await until(has("This device"), 400);
    await click("Continue");
    await until(has("Save your Emergency Kit"));
    await tick("I've stored it somewhere safe");
    await page.sleep(100);
    await click("Finish");
    check("an account, signed in at the identity app in the browser", await until(has("Password and phrase"), 300));

    // The installed app: a window of its own whose trip to the identity app goes nowhere.
    const app = await page.another(VAULT + "/");
    const a = helpers(app);
    await app.send("Page.enable", {});
    await app.send("Fetch.enable", { patterns: [{ urlPattern: `${ID}/*`, resourceType: "Document" }] });
    await a.until(async () => (await a.body()).includes("Sign in with OS"), 150);
    const seenBefore = app.events.length;
    await a.click("Sign in with OS");
    let asked = "";
    await a.until(async () => {
      for (const e of app.events.slice(seenBefore)) {
        if (e.method == "Page.frameRequestedNavigation" && e.params.url.startsWith(ID) && !asked) asked = e.params.url;
        if (e.method == "Fetch.requestPaused" && !e.handled) { e.handled = true; await app.send("Fetch.fulfillRequest", { requestId: e.params.requestId, responseCode: 204, responseHeaders: [] }); }
      }
      return asked != "";
    }, 100);
    await app.sleep(300);
    for (const e of app.events.slice(seenBefore)) if (e.method == "Fetch.requestPaused" && !e.handled) { e.handled = true; await app.send("Fetch.fulfillRequest", { requestId: e.params.requestId, responseCode: 204, responseHeaders: [] }); }
    check("the app's window asks the identity app and stays where it is", asked.includes("#grant1.vault.") && (await a.body()).includes("Sign in with OS"), asked.replace(/\.[a-z2-7]{20,}\./, ".…."));

    // The browser opens what the app asked for: the identity app answers, back to the vault's
    // origin in the browser's window, which passes it on.
    await page.send("Page.navigate", { url: asked });
    check("the browser's window passes the answer on", await until(has("Go back to the app's window"), 300), (await body()).slice(0, 120).replaceAll("\n", " | "));
    check("and opens nothing itself", !(await body()).includes("Nothing here yet"));
    check("the app's window takes it and opens the vault", await a.until(async () => (await a.body()).includes("Nothing here yet"), 200), (await a.body()).slice(0, 120).replaceAll("\n", " | "));
  } catch (e) {
    out.push(`FAIL  threw: ${e.message}`);
  }
  return out;
};
