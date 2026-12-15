// Organizations in headless Chrome (PLAN.md §6): an owner makes one, its domain's `_os` record is
// found by the server and by the page's two resolvers (the back end's DNS stand-in, under
// `mote dev` with DEV_FAKE_DNS=on), invites a member; the member, in a browser of their own, opens
// the link, checks the invitation and makes their account; the owner's browser signs their handle.
//   DEV_FAKE_DNS=on, otherwise as test/id/flows.mjs
//   node ~/mote/tests/real.mjs http://localhost:4877/signup test/id/orgs.mjs
import { createHash } from "node:crypto";

export default async (page) => {
  const out = [];
  try {
    await run(page, out);
  } catch (e) {
    out.push(`FAIL  threw: ${e.message}`);
  }
  return out;
};

const DOMAIN = `acme${Date.now().toString(36).slice(-5)}.example`;
const BACK = "http://localhost:4878";

const tools = (page, out) => {
  const ask = async (method, params) => { const a = await page.send(method, params); if (a.error) throw Error(`${method}: ${a.error.message}`); return a.result; };
  const body = () => page.eval(`document.body?.innerText ?? ""`);
  const until = async (fn, n = 100) => { for (let i = 0; i < n; i++) { if (await fn()) return true; await page.sleep(50); } return false; };
  const has = (t) => async () => (await body()).includes(t);
  const set = (selector, v) => page.eval(`(() => { const i = document.querySelector(${JSON.stringify(selector)}); if (!i) return false; i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event("input", {bubbles: true})); return true })()`);
  const click = (text) => page.eval(`(() => { const b = [...document.querySelectorAll("button, a, label")].filter(e => e.textContent.trim() == ${JSON.stringify(text)})[0]; if (!b) return false; b.click(); return true })()`);
  const tick = (text) => page.eval(`(() => { const e = [...document.querySelectorAll("label, span, div")].find(e => e.childElementCount <= 1 && e.textContent.trim() == ${JSON.stringify(text)}); if (!e) return false; (e.closest("label") ?? e).click(); return true })()`);
  const text = (id) => page.eval(`document.getElementById(${JSON.stringify(id)})?.textContent ?? ""`);
  const said = () => text("said");
  const authenticator = async () => {
    await page.send("WebAuthn.enable", {});
    await ask("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", ctap2Version: "ctap2_1", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: true } });
  };
  // From the password step to the account page.
  const finishSignup = async () => {
    await until(has("Choose a password"));
    await set('input[type="password"]', "correct horse battery staple");
    await click("Continue");
    await until(async () => /^OS1-/.test(await text("account-key")), 100);
    await click("Continue");
    await until(has("Add passkeys"), 400);
    await click("Add");
    await until(has("This device"), 400);
    await click("Continue");
    await until(has("Save your Emergency Kit"));
    await tick("I've stored it somewhere safe");
    await page.sleep(100);
    await click("Finish");
    return until(has("Signed in. Your keys"), 200);
  };
  return { ask, body, until, has, set, click, tick, text, said, authenticator, finishSignup };
};

const handlePath = (addr) => {
  const h = createHash("sha256").update(Buffer.concat([Buffer.from("os/v1/handle"), Buffer.from(addr)])).digest().subarray(0, 16);
  const L = "abcdefghijklmnopqrstuvwxyz234567"; let o = "", acc = 0, bits = 0;
  for (const b of h) { acc = (acc << 8) | b; bits += 8; while (bits >= 5) { bits -= 5; o += L[(acc >>> bits) & 31]; } acc &= (1 << bits) - 1; }
  return bits ? o + L[(acc << (5 - bits)) & 31] : o;
};

const run = async (page, out) => {
  const check = (what, ok, extra = "") => { const line = `${ok ? "pass" : "FAIL"}  ${what}${extra ? ` (${extra})` : ""}`; out.push(line); console.error(line); };
  const o = tools(page, out);
  await page.size(1280, 900);
  await o.authenticator();

  // The owner: an os.email account.
  const owner = `own${Date.now().toString(36).slice(-6)}`;
  await o.until(o.has("Choose your address"));
  await o.set('input[aria-label="Name"]', owner);
  await o.until(o.has("Available"), 100);
  await o.click("Continue");
  check("the owner's account is made", await o.finishSignup());

  // The organization.
  await o.set('input[placeholder="Organization name"]', "Acme");
  await o.set('input[placeholder="Its domain, like acme.com"]', DOMAIN);
  await o.click("Create organization");
  check("an organization is made, its domain not yet verified", await o.until(o.has(`${DOMAIN} not verified yet`), 300), await o.said());
  await o.click("Domain");
  await o.until(async () => (await o.text("os-txt")).startsWith("v=os1"), 100);
  const txt = await o.text("os-txt");
  await o.click("Check");
  await o.until(async () => (await o.said()) != "", 200);
  check("before the record is published, the check says it isn't there", (await o.said()).includes("No _os record"), await o.said());
  await fetch(`${BACK}/v1/dev-dns`, { method: "POST", body: JSON.stringify({ name: `_os.${DOMAIN}`, text: txt }) });
  await o.click("Check");
  check("with it published, both resolvers find it and the domain is verified", await o.until(o.has(`${DOMAIN} verified`), 300) && (await o.body()).split(": found").length == 3, (await o.body()).match(/[^\n]*: (found|not found yet|couldn't ask)/g)?.join("; ") ?? await o.said());

  // An invitation.
  await o.click("Members");
  await o.set('input[aria-label="Invitee"]', "mira");
  await o.click("Make the link");
  check("an invitation link is made, its secret in the fragment", await o.until(async () => (await o.text("invite-link")).includes("/invite#inv1."), 200), await o.said());
  const link = await o.text("invite-link");

  // The member, in a browser of their own.
  const other = await page.another(link);
  const m = tools(other, out);
  await m.authenticator();
  check("the invitation shows who sent it, for which address", await m.until(m.has(`invited you as mira@${DOMAIN}`), 200), (await m.body()).slice(0, 200).replaceAll("\n", " | "));
  check("the page checked the invitation's signature itself", (await m.body()).includes("The invitation is signed by its sender's key"));
  check("the link's secret is gone from the address", !(await other.eval(`location.href`)).includes("#"), await other.eval(`location.href`));
  await m.click("Accept and create account");
  check("the member's account is made", await m.finishSignup(), await m.said());
  check("the member's address is the one invited", (await m.body()).includes(`mira@${DOMAIN}`));
  const before = await fetch(`${BACK}/v1/h/${handlePath(`mira@${DOMAIN}`)}`);
  check("their handle isn't published until an owner signs it", before.status == 404, `${before.status}`);

  // The owner's browser signs it.
  await page.eval(`location.reload()`);
  await page.sleep(600);
  await o.until(async () => (await page.eval(`document.body?.innerText ?? ""`)).includes("Unlock with passkey"), 200);
  await o.click("Unlock with passkey");
  await o.until(o.has("Signed in. Your keys"), 300);
  await o.click("Open");
  if (process.env.SHOTS) await page.shot(`${process.env.SHOTS}/org.png`);
  check("the owner sees a member waiting", await o.until(o.has("1 waiting for their keys to be signed"), 300), (await o.body()).slice(0, 300).replaceAll("\n", " | "));
  await o.click("Sign them in");
  check("the owner's browser signs their handle", await o.until(async () => !(await o.body()).includes("waiting"), 300), await o.said());
  const after = await fetch(`${BACK}/v1/h/${handlePath(`mira@${DOMAIN}`)}`);
  const rec = after.status == 200 ? await after.json() : {};
  check("the member's handle is published, signed as a handle", after.status == 200 && rec.type == "handle", `${after.status}`);

  // Policies.
  await o.click("Policies");
  await o.until(o.has("Require two passkeys"));
  await page.eval(`[...document.querySelectorAll("button")].filter(b => b.textContent.trim() == "Off")[0].click()`);
  check("an owner turns on a policy", await o.until(async () => (await page.eval(`[...document.querySelectorAll("button")].filter(b => b.textContent.trim() == "On").length`)) == 1, 200), await o.said());
};
