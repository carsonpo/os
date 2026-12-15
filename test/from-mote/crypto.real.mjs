// `crypto`'s own cryptography against its vectors (tests/crypto/app.mote): the same twelve checks
// on the page, in a worker and on the back end; what a page fetches of it; how long a proof of
// work takes; and what an old browser is told.
import { readdirSync, readFileSync } from "node:fs";

export default async (page) => {
  const out = [];
  const q = (js) => page.eval(js);
  const text = (id) => q(`document.getElementById(${JSON.stringify(id)}).textContent`);
  const until = async (js, n) => { for (let i = 0; i < n && !(await q(js)); i++) await page.sleep(100); return q(js); };
  const press = (words) => q(`[...document.querySelectorAll("button")].find(b => b.textContent == ${JSON.stringify(words)}).click()`);
  const fetched = () => q(`performance.getEntriesByType("resource").map(e => e.name).filter(n => n.endsWith(".wasm")).map(n => n.split("/").pop().split(".")[0]).sort().join(" ")`);

  // What the build wrote, and what the page asked for before anything was pressed.
  const assets = readdirSync(`${process.env.DIR}/assets`).filter((n) => /^(mlkem|pow|argon2)\.[0-9a-f]{8}\.wasm$/.test(n)).map((n) => n.split(".")[0]).sort();
  out.push(`the build has, as files of their own: ${assets.join(" ")}`);
  const script = readFileSync(`${process.env.DIR}/index.html`, "utf8") + readdirSync(process.env.DIR).filter((n) => n.endsWith(".js")).map((n) => readFileSync(`${process.env.DIR}/${n}`, "utf8")).join("");
  out.push(`the page names each by its path and holds none: ${["mlkem", "pow", "argon2"].map((n) => new RegExp(`"assets/${n}\\.[0-9a-f]{8}\\.wasm"`).test(script)).join(" ")}`);
  await page.sleep(300);
  out.push(`before anything is pressed the page has fetched: ${(await fetched()) || "no battery"}`);

  const ran = {};
  for (const [words, place] of [["Page", "page"], ["Worker", "worker"], ["Back end", "back"]]) {
    await press(words);
    const done = await until(`document.getElementById("done").textContent == "done: ${place}"`, 3000);
    ran[place] = await q(`[...document.querySelectorAll(".line")].map(e => e.textContent)`);
    if (!done) out.push(`${place}: not done; ${await text("failure")}`);
    if (place == "page") {
      out.push("on the page:");
      for (const line of ran.page) out.push("  " + line);
      out.push(`the page has now fetched: ${await fetched()}`);
    } else {
      const same = JSON.stringify(ran[place]) == JSON.stringify(ran.page);
      out.push(`${place == "worker" ? "in a worker (an `off fn`)" : "on the back end (a `server fn`)"}: the same twelve lines: ${same}`);
      if (!same) for (const line of ran[place]) out.push("  " + line);
    }
  }

  // Eight proofs of work of 18 bits (262144 hashes each, on average).
  await press("Pow");
  await until(`document.getElementById("pow").textContent != "0"`, 600);
  const longest = +(await text("pow"));
  out.push(`eight proofs of work of 18 bits, each well under a second: ${longest > 0 && longest < 500}${longest < 500 ? "" : ` (${longest} ms)`}`);

  // A key the browser keeps.
  await press("Held");
  await until(`document.getElementById("held").textContent != "" || document.getElementById("failure").textContent != ""`, 100);
  out.push(`a held key: ${await text("held")}${await text("failure")}; what a persist state kept of it: ${await q(`Object.entries(localStorage).filter(e => e[0].includes("keptKey")).map(e => e[1]).join()`)}`);

  // A browser with no X25519 and no Ed25519 in its WebCrypto: the calls fail and say so.
  await q(`(() => {
    const lacks = (n) => n == "X25519" || n == "Ed25519" || n?.name == "X25519" || n?.name == "Ed25519";
    const no = () => Promise.reject(new DOMException("Unrecognized name.", "NotSupportedError"));
    for (const [name, at] of [["importKey", 2], ["deriveBits", 0], ["sign", 0], ["verify", 0]]) {
      const real = crypto.subtle[name].bind(crypto.subtle);
      crypto.subtle[name] = (...a) => lacks(a[at]) ? no() : real(...a);
    }
  })()`);
  await press("Page");
  await until(`document.getElementById("done").textContent == "done: page"`, 3000);
  const old = await q(`[...document.querySelectorAll(".line")].map(e => e.textContent)`);
  out.push("in a browser with no X25519 and no Ed25519:");
  for (const i of [0, 1, 3]) out.push("  " + old[i]);
  return out;
};
