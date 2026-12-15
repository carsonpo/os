// The project's one piece of JavaScript (PLAN.md §7.1): Cloudflare Email Routing runs it for each
// message to os.email. It posts the raw message to the mail back end's `POST /in`, signed with a
// secret both share, and passes on the back end's refusal so the sender gets a bounce.
// Settings (Worker secrets): IN_URL (https://mail.os.software/in), IN_SECRET (32+ random bytes).
// What it signs: `${time}.${from}.${to}.${spf}.` then the raw bytes, HMAC-SHA256, in hex.
export default {
  async email(message, env) {
    const raw = new Uint8Array(await new Response(message.raw).arrayBuffer());
    // SPF as Cloudflare judged it. (Checked on 1 December: the Worker is not given the Received-SPF
    // and Authentication-Results Cloudflare writes, so this is usually "none"; the mail back end
    // then reads the verdict from Cloudflare's ARC set, which it can verify: carrier.mote, arcSpf.)
    const results = message.headers.get("authentication-results") || message.headers.get("arc-authentication-results") || "";
    const said = results.match(/\bspf=(\w+)/i) || (message.headers.get("received-spf") || "").match(/^\s*(\w+)/);
    const spf = said ? said[1].toLowerCase() : "none";
    const time = Math.floor(Date.now() / 1000).toString();
    const head = new TextEncoder().encode(`${time}.${message.from}.${message.to}.${spf}.`);
    const signed = new Uint8Array(head.length + raw.length);
    signed.set(head, 0);
    signed.set(raw, head.length);
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.IN_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, signed))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const r = await fetch(env.IN_URL, {
      method: "POST",
      body: raw,
      headers: { "content-type": "message/rfc822", "x-os-time": time, "x-os-from": message.from, "x-os-to": message.to, "x-os-spf": spf, "x-os-signature": sig },
    });
    if (r.status >= 500 && r.status < 600 && r.status != 550 && r.status != 552) throw new Error("try again later");
    if (r.status != 200) message.setReject((await r.text()) || "5.0.0 refused");
  },
};
