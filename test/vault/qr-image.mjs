// Makes a PNG of a two-factor QR code (with RSPM's test encoder) for test/vault/flows.mjs.
//   node ~/mote/tests/real.mjs about:blank test/vault/qr-image.mjs   (writes $OUT)
import { encode } from "../../../rspm/test/qr-encode.js";
import { writeFileSync } from "node:fs";

const uri = "otpauth://totp/Ledger:ada@os.email?secret=KRSXG5CTMVRXEZLU&issuer=Ledger";
export default async (page) => {
  const q = encode([{ byte: uri }], { level: "M" });
  const scale = 8, quiet = 4, w = (q.size + 2 * quiet) * scale;
  let rects = "";
  for (let y = 0; y < q.size; y++) for (let x = 0; x < q.size; x++) if (q.modules[y * q.size + x]) rects += `<rect x="${(x + quiet) * scale}" y="${(y + quiet) * scale}" width="${scale}" height="${scale}"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${w}"><rect width="${w}" height="${w}" fill="#fff"/>${rects}</svg>`;
  await page.send("Page.navigate", { url: "data:image/svg+xml;base64," + Buffer.from(svg).toString("base64") });
  await page.sleep(500);
  const shot = await page.send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: w, height: w, scale: 1 } });
  writeFileSync(process.env.OUT, Buffer.from(shot.result.data, "base64"));
  return [`wrote ${process.env.OUT} (${q.size} modules) for ${uri}`];
};
