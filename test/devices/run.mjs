// test/devices/app.mote in headless Chrome with two virtual authenticators that have the PRF:
// what each device should print, so a real device's report can be compared with it.
//   mote dev test/devices/app.mote --port 4895
//   node ~/mote/tests/real.mjs http://localhost:4895/ test/devices/run.mjs
export default async (page) => {
  const ask = async (method, params) => { const a = await page.send(method, params); if (a.error) throw Error(`${method}: ${a.error.message}`); return a.result; };
  const report = () => page.eval(`document.querySelector("pre").textContent`);
  const press = async (words, until) => {
    await page.eval(`[...document.querySelectorAll("button")].find(b => b.textContent.startsWith(${JSON.stringify(words)})).click()`);
    for (let i = 0; i < 1200 && !(await until()); i++) await page.sleep(50);
  };
  await page.send("WebAuthn.enable", {});
  const common = { protocol: "ctap2", ctap2Version: "ctap2_1", hasUserVerification: true, isUserVerified: true, hasPrf: true, automaticPresenceSimulation: false };
  const inner = (await ask("WebAuthn.addVirtualAuthenticator", { options: { ...common, transport: "internal", hasResidentKey: true } })).authenticatorId;
  const usb = (await ask("WebAuthn.addVirtualAuthenticator", { options: { ...common, transport: "usb", hasResidentKey: false } })).authenticatorId;
  const only = async (which) => {
    await ask("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId: inner, enabled: which == inner });
    await ask("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId: usb, enabled: which == usb });
  };
  const lines = async () => (await report()).split("\n").length;
  await press("1.", async () => (await report()).includes("Encodings"));
  await press("2.", async () => !(await report()).includes("supported: \n") && !(await report()).endsWith("supported: "));
  await only(inner);
  let n = await lines(); await press("3.", async () => (await lines()) > n);
  await only(usb);
  n = await lines(); await press("4.", async () => (await lines()) > n);
  for (const which of [inner, usb]) { await only(which); n = await lines(); await press("5.", async () => (await lines()) > n); }
  await only(inner);
  n = await lines(); await press("6.", async () => (await lines()) > n);
  return [await report(), await page.eval(`document.querySelector("text, span, div[style*=danger]")?.textContent ?? ""`)];
};
