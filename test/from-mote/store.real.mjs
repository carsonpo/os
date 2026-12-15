// RSPM's store asked by a real browser's page of another origin (tests/all.sh real_store): the
// store is on http://127.0.0.1:7141, and this page is opened twice from one static server, as
// http://localhost:7150 (an origin the store's APP_ORIGINS names) and as http://127.0.0.1:7150
// (one it does not). What the browser lets each page's script do says whether the answers
// `cors=` writes, the preflight's among them, are what a browser wants.
export default async (page) => {
  const out = [];
  const q = (js) => page.eval(js);
  const api = "http://127.0.0.1:7141/v1/";
  const tryIt = (js) => q(`(async () => { try { return await (${js})() } catch (e) { return "blocked: " + e.name } })()`);
  out.push("  a page of " + await q(`location.origin`));
  out.push("    GET pow: " + await tryIt(`async () => { const r = await fetch("${api}pow", {cache: "no-store"}); return r.status + " " + JSON.stringify(await r.json()).slice(0, 8) }`));
  out.push("    HEAD a block not there, random query: " + await tryIt(`async () => { const r = await fetch("${api}b/aaaaaaaaaaaaaaaaaaaaaaaaaa?n=" + Math.random(), {method: "HEAD", cache: "no-store"}); return r.status }`));
  out.push("    PUT with the store's headers (preflighted; refused for its work, and the status is read): " + await tryIt(`async () => { const r = await fetch("${api}b/aaaaaaaaaaaaaaaaaaaaaaaaaa", {method: "PUT", body: new Uint8Array(4096), headers: {"Content-Type": "application/octet-stream", "RSPM-PoW": "1.x", "RSPM-Tag": "deadbeef"}}); return r.status + " " + await r.text() }`));
  out.push("    PUT with a header the route does not name: " + await tryIt(`async () => { const r = await fetch("${api}b/aaaaaaaaaaaaaaaaaaaaaaaaaa", {method: "PUT", body: "x", headers: {"X-Other": "1"}}); return r.status }`));
  out.push("    DELETE (preflighted): " + await tryIt(`async () => { const r = await fetch("${api}b/aaaaaaaaaaaaaaaaaaaaaaaaaa", {method: "DELETE", body: new Uint8Array(32), headers: {"RSPM-PoW": "1.x", "RSPM-Tag": "deadbeef"}}); return r.status }`));
  return out;
};
