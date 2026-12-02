// Fetches AI news feeds, extracts model announcements/rumors with GitHub Models,
// and keeps data/models.json + data/news.json to a rolling 90-day window.
// Usage: node scripts/update.mjs [--no-llm]
import { readFile, writeFile } from "node:fs/promises";
import { extract } from "./extract.mjs";

const WINDOW_DAYS = 90;
const DAY = 86400000;
const NOW = Date.now();
const CUTOFF = NOW - WINDOW_DAYS * DAY;
// Optional AI extraction via any OpenAI-compatible API. Defaults to Google Gemini's free tier.
// Without a key, the rule-based extractor in extract.mjs is used.
const TOKEN = process.env.LLM_API_KEY || "";
const LLM_BASE = process.env.LLM_BASE_URL || "https://generativelanguage.googleapis.com/v1beta/openai";
const LLM_MODEL = process.env.LLM_MODEL || "gemini-2.5-flash";
const NO_LLM = process.argv.includes("--no-llm") || !TOKEN;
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
const backfill = modelsDoc.models.length === 0;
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
  specs: {params, context, modalities (array), open_weights (bool)} - ONLY values explicitly stated in the item, otherwise null.
Reuse names/companies from the KNOWN lists when they refer to the same thing. Never invent facts.
Reply with JSON: {"items":[{"i":0,"relevant":true,"tags":[],"models":[]}]}`;

async function callLLM(batch, known) {
  const user =
    `KNOWN MODELS: ${known.models.join("; ") || "none"}\nKNOWN COMPANIES: ${known.companies.join("; ") || "none"}\n\nITEMS:\n` +
    batch.map((it, i) => `${i}. [${it.date.slice(0, 10)}] (${it.source}) ${it.title}${it.snippet ? " — " + it.snippet : ""}`).join("\n");
  const res = await fetch(`${LLM_BASE}/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: LLM_MODEL,
      temperature: 0,
      response_format: { type: "json_object" },
      messages: [{ role: "system", content: SYSTEM }, { role: "user", content: user }],
    }),
    signal: AbortSignal.timeout(90000),
  });
  if (!res.ok) throw new Error(`LLM HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  const content = data.choices[0].message.content.replace(/^```(?:json)?\s*|\s*```$/g, "");
  const parsed = JSON.parse(content);
  if (!Array.isArray(parsed.items)) throw new Error("LLM reply missing items[]");
  return parsed.items;
}

// ---------- merge ----------
const RANK = { rumored: 0, announced: 1, released: 2 };
const modelMap = new Map(modelsDoc.models.map((m) => [m.id, m]));

function mergeModel(c, item) {
  if (!c?.name || !(c.status in RANK)) return;
  const id = slug(c.name);
  if (!id) return;
  const day = item.date.slice(0, 10);
  const source = { title: item.title, url: item.url, source: item.source, date: day };
  let m = modelMap.get(id);
  if (!m) {
    m = {
      id, name: c.name, company: c.company || "Unknown", status: c.status,
      confidence: c.status === "rumored" ? c.confidence || "low" : null,
      first_seen: day, last_seen: day, summary: c.summary || "",
      specs: { params: null, context: null, modalities: null, open_weights: null },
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
if (!NO_LLM && TOKEN) {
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
        const ids = (r.models || []).map((c) => mergeModel(c, item)).filter(Boolean);
        newsByUrl.set(k, { ...item, tags: r.tags || [], models: [...new Set(ids)] });
      }
      llmOk++;
      console.log(`batch ${b + 1}: ok (${results.length} items)`);
    } catch (e) {
      llmFail++;
      console.warn(`batch ${b + 1}: ${e.message}`);
      if (/HTTP (401|403|429)/.test(e.message)) break; // auth or rate limit: retry next run
    }
    await new Promise((r) => setTimeout(r, 5000)); // stay under per-minute limits
  }
} else {
  // Rule-based extraction. Cheap and deterministic, so it re-runs over every
  // unprocessed item each time (and an AI key added later can still process them).
  console.log("no LLM key: using rule-based extraction");
  for (const item of todo) {
    const k = normUrl(item.url);
    const r = extract(item);
    if (!r.relevant) { newsByUrl.delete(k); continue; }
    const ids = r.models.map((c) => mergeModel(c, item)).filter(Boolean);
    for (const name of r.mentions) if (modelMap.has(slug(name))) ids.push(slug(name));
    newsByUrl.set(k, { ...item, tags: r.tags, models: [...new Set(ids)] });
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
if (!NO_LLM && TOKEN && llmFail > 0 && llmOk === 0) process.exitCode = 0; // fail-soft: still deploy feed data
