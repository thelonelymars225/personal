// Fetches AI news feeds, extracts model announcements/rumors with Claude
// (or rule-based matching when no ANTHROPIC_API_KEY is set), and keeps
// data/models.json + data/news.json to a rolling 90-day window.
// Usage: node scripts/update.mjs [--no-llm]
import { readFile, writeFile } from "node:fs/promises";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { extract } from "./extract.mjs";
import { loadEpochScores } from "./epoch.mjs";

const WINDOW_DAYS = 90;
const DAY = 86400000;
const NOW = Date.now();
const CUTOFF = NOW - WINDOW_DAYS * DAY;
const LLM_MODEL = process.env.LLM_MODEL || "claude-opus-5-5";
const NO_LLM = process.argv.includes("--no-llm") || !process.env.ANTHROPIC_API_KEY;
const BATCH_SIZE = 30;
const MAX_BATCHES = 25;

const MODELS_FILE = new URL("../data/models.json", import.meta.url);
const NEWS_FILE = new URL("../data/news.json", import.meta.url);
const STATE_FILE = new URL("../data/state.json", import.meta.url);

const readJson = async (f, fallback) => {
  try { return JSON.parse(await readFile(f, "utf8")); } catch { return fallback; }
};

const modelsDoc = await readJson(MODELS_FILE, { updated: null, models: [] });
const newsDoc = await readJson(NEWS_FILE, { updated: null, items: [] });
const state = await readJson(STATE_FILE, { processed: {} });

// First run (or empty data): look back the full window to backfill.
// Also backfill the first time Claude runs, so it sees the full 90 days, not just what the rules kept.
const backfill = modelsDoc.models.length === 0 || (!NO_LLM && !modelsDoc.models.some((m) => m.by === "claude"));
const lookbackDays = backfill ? WINDOW_DAYS : 3;
console.log(`backfill=${backfill} lookback=${lookbackDays}d llm=${!NO_LLM}`);

// ---------- feeds ----------
const gnews = (q) =>
  `https://news.google.com/rss/search?q=${encodeURIComponent(`${q} when:${lookbackDays}d`)}&hl=en-US&gl=US&ceid=US:en`;

const RSS_FEEDS = [
  ["OpenAI", "https://openai.com/news/rss.xml"],
  ["Google DeepMind", "https://deepmind.google/blog/rss.xml"],
  ["Google AI Blog", "https://blog.google/technology/ai/rss/"],
  ["Hugging Face", "https://huggingface.co/blog/feed.xml"],
  ["Mistral", "https://mistral.ai/rss.xml"],
  ["The Verge", "https://www.theverge.com/rss/ai-artificial-intelligence/index.xml"],
  ["TechCrunch", "https://techcrunch.com/category/artificial-intelligence/feed/"],
  ...[
    "AI model leak OR rumor OR reportedly",
    "new AI model release",
    "OpenAI new model",
    "Anthropic Claude model",
    "Google Gemini model",
    "Meta Llama model",
    "xAI Grok model",
    "DeepSeek model",
    "Qwen OR Alibaba AI model",
    "Mistral AI model",
    "open-weights model release",
  ].map((q) => ["Google News", gnews(q)]),
];

const HN_QUERIES = ["LLM", "model release", "open weights", "GPT", "Claude", "Gemini", "Llama", "DeepSeek", "Qwen"];

const decode = (s = "") =>
  s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&")
    .replace(/\s+/g, " ").trim();

const tag = (block, name) => {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i"));
  return m ? m[1] : "";
};

function parseFeed(xml, fallbackSource) {
  const out = [];
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>|<entry[\s>][\s\S]*?<\/entry>/gi) || [];
  for (const b of blocks) {
    let url = decode(tag(b, "link"));
    if (!url) url = (b.match(/<link[^>]*href="([^"]+)"/i) || [])[1] || "";
    const date = Date.parse(decode(tag(b, "pubDate") || tag(b, "published") || tag(b, "updated") || tag(b, "dc:date")));
    const title = decode(tag(b, "title"));
    if (!url || !title || !date) continue;
    out.push({
      title,
      url,
      source: decode(tag(b, "source")) || fallbackSource,
      date: new Date(date).toISOString(),
      snippet: decode(tag(b, "description") || tag(b, "summary") || tag(b, "content")).slice(0, 200),
    });
  }
  return out;
}

async function get(url) {
  const res = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0 (model-radar bot)" },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}

async function fetchAll() {
  const since = Math.floor((NOW - lookbackDays * DAY) / 1000);
  const jobs = [
    ...RSS_FEEDS.map(async ([src, url], i) => {
      // Space out Google News requests; it rate-limits bursts.
      if (src === "Google News") await new Promise((r) => setTimeout(r, i * 700));
      return parseFeed(await (await get(url)).text(), src);
    }),
    ...HN_QUERIES.map(async (q) => {
      const url = `https://hn.algolia.com/api/v1/search_by_date?query=${encodeURIComponent(q)}&tags=story&hitsPerPage=50&numericFilters=${encodeURIComponent(`created_at_i>${since},points>40`)}`;
      const { hits } = await (await get(url)).json();
      return hits.filter((h) => h.url).map((h) => ({
        title: h.title, url: h.url, source: "Hacker News", date: h.created_at, snippet: "",
      }));
    }),
  ];
  const results = await Promise.allSettled(jobs);
  const items = [];
  results.forEach((r, i) => {
    if (r.status === "fulfilled") items.push(...r.value);
    else console.warn(`feed ${i} failed: ${r.reason?.message}`);
  });
  return items;
}

// ---------- filtering ----------
const AI_RE = /\b(model|models|llm|gpt[-\w.]*|o\d|claude|gemini|gemma|llama|grok|deepseek|qwen|mistral|mixtral|phi-?\d|sora|veo|imagen|midjourney|flux|kimi|glm|nemotron|release[sd]?|launch(es|ed)?|unveil[s]?|leak(s|ed)?|rumou?r(s|ed)?|reportedly|open[- ]weights?|open[- ]source|reasoning|multimodal|benchmark)\b/i;

const normUrl = (u) => u.replace(/[?#].*$/, "").replace(/\/$/, "");
const slug = (s = "") => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

// ---------- LLM ----------
const SYSTEM = `You classify AI news headlines and extract AI MODEL announcements.
For each numbered item decide:
- relevant: true only if it is about a specific AI model (LLM, image/video/audio/speech/embedding model) being announced, released, updated, benchmarked, leaked or rumored. Business news, funding, lawsuits, policy, generic product features without a model = false.
- tags: subset of ["release","announcement","rumor","leak","benchmark","open-weights","update"].
- models: specific NAMED models the item is about (e.g. "GPT-5.5", "Gemini 3 Pro"). Empty if none. For each:
  name (official name, no company prefix unless part of the name), company,
  status: "released" (publicly usable now), "announced" (officially announced, not yet available), or "rumored" (leak, report, unconfirmed),
  confidence: for rumored only "low"|"medium"|"high", else null,
  summary: one short factual sentence,
  specs: params, context, modalities, open_weights - ONLY values explicitly stated in the item, otherwise null.
  benchmarks: benchmark results for this model that the item states with an actual number (e.g. name "SWE-bench Verified", score "82.1%"). Empty if none. Never estimate.
Reuse names/companies from the KNOWN lists when they refer to the same thing. Never invent facts.
Return one entry per numbered item.`;

const Result = z.object({
  items: z.array(z.object({
    i: z.number().int(),
    relevant: z.boolean(),
    tags: z.array(z.enum(["release", "announcement", "rumor", "leak", "benchmark", "open-weights", "update"])),
    models: z.array(z.object({
      name: z.string(),
      company: z.string(),
      status: z.enum(["released", "announced", "rumored"]),
      confidence: z.enum(["low", "medium", "high"]).nullable(),
      summary: z.string(),
      specs: z.object({
        params: z.string().nullable(),
        context: z.string().nullable(),
        modalities: z.array(z.string()).nullable(),
        open_weights: z.boolean().nullable(),
      }),
      benchmarks: z.array(z.object({ name: z.string(), score: z.string() })),
    })),
  })),
});

const client = NO_LLM ? null : new Anthropic(); // reads ANTHROPIC_API_KEY

async function callLLM(batch, known) {
  const user =
    `KNOWN MODELS: ${known.models.join("; ") || "none"}\nKNOWN COMPANIES: ${known.companies.join("; ") || "none"}\n\nITEMS:\n` +
    batch.map((it, i) => `${i}. [${it.date.slice(0, 10)}] (${it.source}) ${it.title}${it.snippet ? " — " + it.snippet : ""}`).join("\n");
  const res = await client.beta.messages.parse({
    model: LLM_MODEL,
    max_tokens: 16000,
    system: SYSTEM,
    messages: [{ role: "user", content: user }],
    output_config: { effort: "low", format: betaZodOutputFormat(Result) },
    // Server-side refusal fallback isn't available for Haiku; use it on other models.
    ...(LLM_MODEL.includes("haiku") ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" }),
  });
  if (res.stop_reason === "refusal") throw new Error("model declined this batch");
  if (!res.parsed_output) throw new Error(`no parsed output (stop_reason=${res.stop_reason})`);
  return res.parsed_output.items;
}

function applyRules(item) {
  const k = normUrl(item.url);
  const r = extract(item);
  if (!r.relevant) { newsByUrl.delete(k); return; }
  const ids = r.models.map((c) => mergeModel(c, item, "rules")).filter(Boolean);
  for (const name of r.mentions) if (modelMap.has(slug(name))) ids.push(slug(name));
  newsByUrl.set(k, { ...item, tags: r.tags, models: [...new Set(ids)] });
}

// ---------- merge ----------
const RANK = { rumored: 0, announced: 1, released: 2 };
const modelMap = new Map(modelsDoc.models.map((m) => [m.id, m]));

// `by` records who created the entry. Rule-based entries are replaced, not
// merged into, once Claude reports on the same model (their status may be wrong).
function mergeModel(c, item, by) {
  if (!c?.name || !(c.status in RANK)) return;
  const id = slug(c.name);
  if (!id) return;
  const day = item.date.slice(0, 10);
  const source = { title: item.title, url: item.url, source: item.source, date: day };
  let m = modelMap.get(id);
  if (m && m.by !== "claude" && by === "claude") m = null;
  if (!m) {
    m = {
      id, name: c.name, company: c.company || "Unknown", status: c.status,
      confidence: c.status === "rumored" ? c.confidence || "low" : null,
      first_seen: day, last_seen: day, summary: c.summary || "",
      specs: { params: null, context: null, modalities: null, open_weights: null },
      by,
      sources: [],
    };
    modelMap.set(id, m);
  }
  if (RANK[c.status] > RANK[m.status]) {
    m.status = c.status;
    if (c.summary) m.summary = c.summary;
  }
  if (m.status !== "rumored") m.confidence = null;
  else if (c.confidence) m.confidence = c.confidence;
  if (day < m.first_seen) m.first_seen = day;
  if (day > m.last_seen) m.last_seen = day;
  if (!m.summary && c.summary) m.summary = c.summary;
  for (const k of Object.keys(m.specs)) {
    const v = c.specs?.[k];
    if (m.specs[k] == null && v != null && v !== "" && !(Array.isArray(v) && !v.length)) m.specs[k] = v;
  }
  for (const b of c.benchmarks || []) {
    if (!b?.name || !b?.score) continue;
    m.benchmarks ??= [];
    const old = m.benchmarks.find((x) => x.name.toLowerCase() === b.name.toLowerCase());
    if (old) Object.assign(old, { score: b.score, url: item.url, date: day });
    else if (m.benchmarks.length < 8) m.benchmarks.push({ name: b.name, score: b.score, url: item.url, date: day });
  }
  if (!m.sources.some((s) => normUrl(s.url) === normUrl(item.url))) m.sources.push(source);
  m.sources.sort((a, b) => b.date.localeCompare(a.date));
  m.sources = m.sources.slice(0, 12);
  return id;
}

// ---------- main ----------
const fetched = await fetchAll();
console.log(`fetched ${fetched.length} raw items`);

const seen = new Set();
const fresh = fetched
  .filter((it) => Date.parse(it.date) >= CUTOFF && AI_RE.test(it.title))
  .filter((it) => {
    const k = normUrl(it.url);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

const newsByUrl = new Map(newsDoc.items.map((n) => [normUrl(n.url), n]));
// New items, plus earlier ones still waiting for the LLM (failed or over the batch cap).
const todoMap = new Map();
for (const it of [...newsDoc.items, ...fresh]) {
  const k = normUrl(it.url);
  if (!state.processed[k] && Date.parse(it.date) >= CUTOFF) {
    const { tags, models, ...raw } = it;
    todoMap.set(k, raw);
  }
}
const todo = [...todoMap.values()];
todo.sort((a, b) => a.date.localeCompare(b.date)); // oldest first so status moves forward naturally
console.log(`${fresh.length} relevant-looking, ${todo.length} not yet processed`);

// Always surface new items in the news feed, even if the LLM is unavailable.
for (const it of todo) {
  const k = normUrl(it.url);
  if (!newsByUrl.has(k)) newsByUrl.set(k, { ...it, tags: [], models: [] });
}

let llmOk = 0, llmFail = 0;
if (!NO_LLM) {
  for (let b = 0; b < MAX_BATCHES && b * BATCH_SIZE < todo.length; b++) {
    const batch = todo.slice(b * BATCH_SIZE, (b + 1) * BATCH_SIZE);
    const known = {
      models: [...modelMap.values()].map((m) => m.name).slice(-150),
      companies: [...new Set([...modelMap.values()].map((m) => m.company))],
    };
    try {
      const results = await callLLM(batch, known);
      for (const r of results) {
        const item = batch[r.i];
        if (!item) continue;
        const k = normUrl(item.url);
        state.processed[k] = item.date;
        if (!r.relevant) { newsByUrl.delete(k); continue; }
        const ids = (r.models || []).map((c) => mergeModel(c, item, "claude")).filter(Boolean);
        newsByUrl.set(k, { ...item, tags: r.tags || [], models: [...new Set(ids)] });
      }
      llmOk++;
      console.log(`batch ${b + 1}: ok (${results.length} items)`);
    } catch (e) {
      llmFail++;
      console.warn(`batch ${b + 1}: ${e.message}`);
      // Bad key, no credit or rate limited: stop and retry next run.
      if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError ||
          e instanceof Anthropic.RateLimitError || e instanceof Anthropic.BadRequestError) break;
    }
  }
}
// Anything Claude didn't get to (no key, errors, or over the per-run cap)
// still gets rule-based extraction so the site keeps updating.
// Once Claude is working, drop entries that only the rules produced.
if (llmOk > 0) for (const [id, m] of modelMap) if (m.by !== "claude") modelMap.delete(id);
const leftover = llmOk > 0 ? [] : todo.filter((it) => !state.processed[normUrl(it.url)]);
if (leftover.length) console.log(`rule-based extraction for ${leftover.length} items`);
for (const item of leftover) applyRules(item);

// ---------- benchmark scores (Epoch AI) ----------
// Recomputed every run so scores follow Epoch's updates. If the download
// failed, models keep the scores from the previous run.
if (process.env.EPOCH_DIR) {
  try {
    const epoch = await loadEpochScores(process.env.EPOCH_DIR);
    let matched = 0;
    for (const m of modelMap.values()) {
      const s = epoch.get(m.id) || epoch.get(`${m.id}-0`); // e.g. "Mistral Large 4" is "mistral-large-4.0" there
      if (s) { m.scores = s; matched++; } else delete m.scores;
    }
    console.log(`epoch scores: ${matched} models matched`);
  } catch (e) {
    console.warn(`epoch scores skipped: ${e.message}`);
  }
}

// ---------- prune to window & write ----------
const cutoffDay = new Date(CUTOFF).toISOString().slice(0, 10);
const models = [...modelMap.values()]
  .filter((m) => m.last_seen >= cutoffDay)
  .sort((a, b) => b.last_seen.localeCompare(a.last_seen));
const news = [...newsByUrl.values()]
  .filter((n) => Date.parse(n.date) >= CUTOFF)
  .sort((a, b) => b.date.localeCompare(a.date))
  .slice(0, 400);
for (const [k, d] of Object.entries(state.processed)) if (Date.parse(d) < CUTOFF) delete state.processed[k];

const stamp = new Date(NOW).toISOString();
await writeFile(MODELS_FILE, JSON.stringify({ updated: stamp, models }, null, 2) + "\n");
await writeFile(NEWS_FILE, JSON.stringify({ updated: stamp, items: news }, null, 2) + "\n");
await writeFile(STATE_FILE, JSON.stringify(state) + "\n");
console.log(`wrote ${models.length} models, ${news.length} news items (llm batches ok=${llmOk} fail=${llmFail})`);
