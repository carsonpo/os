// A stand-in for OpenRouter's API (PLAN.md §24.5.7, steps 11 and 14), in the shapes its docs give
// (read 1 December 2026): `GET /api/v1/models`, `POST /api/v1/chat/completions` with `stream: true`
// as server-sent events (": OPENROUTER PROCESSING" comments, `data: {chunk}`, usage on the last
// chunk before `data: [DONE]`), errors as `{error: {code, message}}`, and `Access-Control-Allow-
// Origin: *` as the real one sends. Only the key `test-key` is taken.
//
// What the last message says steers it: "slow" streams 400 words a tenth of a second apart (to
// stop one midway), "fail" ends with a mid-stream error chunk, anything else streams a fixed
// answer that quotes it. `GET /api/v1/_seen` says what the stand-in saw last: the headers and
// body of the last request, how many chunks it sent, and whether the client went away early.
//
//   node test/chat/openrouter-standin.mjs [port]      (4889 unless said)
import { createServer } from "node:http";

const port = Number(process.argv[2] ?? "4889");
let seen = { headers: {}, body: null, sent: 0, aborted: false, done: false };

const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "Authorization,Content-Type,HTTP-Referer,X-OpenRouter-Title,X-Title", "access-control-allow-methods": "GET,POST,OPTIONS", "access-control-expose-headers": "X-Generation-Id" };
const json = (res, status, body) => { res.writeHead(status, { ...cors, "content-type": "application/json" }); res.end(JSON.stringify(body)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const models = [
  { id: "openai/gpt-4o-mini", name: "OpenAI: GPT-4o-mini", context_length: 128000, pricing: { prompt: "0.00000015", completion: "0.0000006" }, architecture: { input_modalities: ["text", "image", "file"], output_modalities: ["text"] }, supported_parameters: ["temperature", "max_tokens"] },
  { id: "anthropic/claude-opus-5.5", name: "Anthropic: Claude Opus 5.5", context_length: 1000000, pricing: { prompt: "0.000005", completion: "0.000025" }, architecture: { input_modalities: ["text", "image", "file"], output_modalities: ["text"] }, supported_parameters: ["reasoning", "temperature"] },
  { id: "meta-llama/llama-4-maverick:free", name: "Meta: Llama 4 Maverick (free)", context_length: 256000, pricing: { prompt: "0", completion: "0" }, architecture: { input_modalities: ["text"], output_modalities: ["text"] }, supported_parameters: ["temperature"] },
];

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  if (req.method == "OPTIONS") { res.writeHead(204, cors); return res.end(); }
  if (req.method == "GET" && url.pathname == "/api/v1/_seen") return json(res, 200, seen);
  if (req.method == "GET" && url.pathname == "/api/v1/models") return json(res, 200, { data: models, total_count: models.length, links: { next: null } });
  if (req.method != "POST" || url.pathname != "/api/v1/chat/completions") return json(res, 404, { error: { code: 404, message: "Not Found" } });
  let text = "";
  for await (const part of req) text += part;
  const body = JSON.parse(text || "{}");
  seen = { headers: req.headers, body, sent: 0, aborted: false, done: false };
  if (req.headers.authorization != "Bearer test-key") return json(res, 401, { error: { code: 401, message: "No auth credentials found" } });
  if (!models.some((m) => m.id == body.model)) return json(res, 400, { error: { code: 400, message: `${body.model} is not a valid model ID` } });
  const last = body.messages?.at(-1)?.content;
  const asked = typeof last == "string" ? last : (last ?? []).filter((p) => p.type == "text").map((p) => p.text).join(" ");
  const id = `gen-${Date.now()}`;
  const chunk = (delta, finish = null, extra = {}) => ({ id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: body.model, provider: "Stand-in", choices: [{ index: 0, delta, finish_reason: finish, native_finish_reason: finish }], ...extra });
  if (!body.stream) {
    const answer = `You said: ${asked}`;
    return json(res, 200, { id, object: "chat.completion", model: body.model, choices: [{ index: 0, message: { role: "assistant", content: answer }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9, cost: 0.0000042 } });
  }
  res.writeHead(200, { ...cors, "content-type": "text/event-stream", "cache-control": "no-cache", "x-generation-id": id });
  res.on("close", () => { if (!seen.done) seen.aborted = true; });
  const send = (o) => { if (!res.destroyed) { res.write(`data: ${JSON.stringify(o)}\n\n`); seen.sent++; } };
  res.write(": OPENROUTER PROCESSING\n\n");
  await sleep(50);
  res.write(": OPENROUTER PROCESSING\n\n");
  const words = /slow/.test(asked) ? Array.from({ length: 400 }, (_, i) => `word${i} `) : `You said: ${asked}. This answer came from the stand-in, a piece at a time.`.split(/(?<= )/);
  send(chunk({ role: "assistant", content: "" }));
  for (const w of words) {
    if (res.destroyed) return;
    await sleep(/slow/.test(asked) ? 100 : 15);
    send(chunk({ content: w }));
  }
  if (/fail/.test(asked)) {
    send(chunk({ content: "" }, "error", { error: { code: 502, message: "The provider went away", metadata: { error_type: "provider_unavailable" } } }));
    seen.done = true;
    return res.end();
  }
  send(chunk({ content: "" }, "stop"));
  send(chunk({ content: "" }, "stop", { usage: { prompt_tokens: 12, completion_tokens: words.length, total_tokens: 12 + words.length, cost: 0.0000123, is_byok: false, cost_details: { upstream_inference_cost: null }, prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0 } } }));
  res.write("data: [DONE]\n\n");
  seen.done = true;
  res.end();
}).listen(port, () => console.log(`stand-in on ${port}`));
