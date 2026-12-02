// Rule-based model extraction from headlines. No AI, no API key.
// Returns { relevant, tags, models: [{name, company, status, confidence, summary, specs}] }

const V = String.raw`\d+(?:\.\d+)*`;
const FAMILIES = [
  ["OpenAI", String.raw`GPT[- ]?${V}(?:o)?(?:[- ](?:mini|nano|pro|turbo|codex|oss))*|o${V}(?:[- ](?:mini|pro))?(?=\b)|Sora[- ]?${V}|gpt-oss(?:-\d+b)?`],
  ["Anthropic", String.raw`Claude(?:[- ](?:Opus|Sonnet|Haiku|Fable))?[- ]${V}(?:[- ](?:Opus|Sonnet|Haiku|Fable))?|Claude[- ](?:Opus|Sonnet|Haiku|Fable)`],
  ["Google", String.raw`Gemini[- ]${V}(?:[- ](?:Pro|Flash(?:[- ]Lite)?|Ultra|Nano|Deep Think))*|Gemma[- ]?${V}n?|Veo[- ]?${V}|Imagen[- ]?${V}|Genie[- ]?${V}|Nano Banana(?:[- ](?:Pro|${V}))?`],
  ["Meta", String.raw`Llama[- ]?${V}(?:[- ](?:Scout|Maverick|Behemoth))?|Llama[- ](?:Scout|Maverick|Behemoth)`],
  ["xAI", String.raw`Grok[- ]?${V}(?:[- ](?:mini|Heavy|Fast|Code))?`],
  ["DeepSeek", String.raw`DeepSeek[- ](?:V${V}|R${V})(?:[- ](?:Exp|Terminus|Speciale))?`],
  ["Alibaba", String.raw`Qwen[- ]?${V}(?:[- ](?:Max|Coder|VL|Omni|Next|Image))*`],
  ["Mistral", String.raw`(?:Mistral|Magistral|Devstral|Codestral|Ministral|Voxtral|Pixtral)(?:[- ](?:Large|Medium|Small|Transcribe))?[- ]?${V}|Mistral[- ](?:Large|Medium|Small)`],
  ["Microsoft", String.raw`Phi[- ]${V}(?:[- ](?:mini|reasoning))?|MAI-[\w-]+`],
  ["Moonshot AI", String.raw`Kimi[- ]K${V}(?:[- ](?:Thinking))?`],
  ["Zhipu AI", String.raw`GLM[- ]${V}(?:[- ]?V)?`],
  ["MiniMax", String.raw`MiniMax[- ]M${V}`],
  ["NVIDIA", String.raw`Nemotron(?:[- ]\w+)?[- ]?${V}?`],
  ["Black Forest Labs", String.raw`FLUX[.\- ]${V}(?:[- ](?:Pro|Kontext|Dev))?`],
  ["Midjourney", String.raw`Midjourney[- ]V${V}`],
  ["Amazon", String.raw`Nova[- ](?:Pro|Lite|Premier|Micro|Sonic|Act)(?:[- ]${V})?|Nova[- ]${V}(?:[- ](?:Pro|Lite))?`],
];
const COMPILED = FAMILIES.map(([company, re]) => [company, new RegExp(`\\b(?:${re})\\b`, "gi")]);

const RUMOR = /\b(leak(?:s|ed)?|rumou?r(?:s|ed)?|reportedly|report(?:s|ed)? (?:says|claims)|spotted|hint(?:s|ed)?|tease[sd]?|could (?:launch|release)|expected to|in testing|coming soon|insiders?|sources say)\b/i;
const RELEASED = /\b(releases?d?|launch(?:es|ed)?|now available|available now|rolls? out|rolling out|ships?|open[- ]sources?d?|drops|is here|debuts?|general availability|GA)\b/i;
const ANNOUNCED = /\b(announc(?:es|ed|ing)|unveil(?:s|ed)?|previews?|introduc(?:es|ed|ing)|reveals?)\b/i;
const OFFICIAL = new Set(["OpenAI", "Google DeepMind", "Google AI Blog", "blog.google", "Mistral", "Hugging Face"]);
const BENCH = /\b(benchmark|leaderboard|evals?|scores?)\b/i;
const OPEN = /\bopen[- ](?:weights?|source[sd]?)\b/i;

const tidy = (n) =>
  n.replace(/\s+/g, " ").trim()
    .replace(/\b(mini|nano|pro|turbo|flash|lite|ultra|large|medium|small|max|heavy|fast|thinking)\b/gi, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase())
    .replace(/^gpt/i, "GPT").replace(/^claude/i, "Claude").replace(/^gemini/i, "Gemini").replace(/^llama/i, "Llama")
    .replace(/^grok/i, "Grok").replace(/^deepseek/i, "DeepSeek").replace(/^qwen/i, "Qwen").replace(/^gemma/i, "Gemma")
    .replace(/^kimi/i, "Kimi").replace(/^flux/i, "FLUX").replace(/^glm/i, "GLM");

function specsFrom(text) {
  const ctx = text.match(/\b(\d+(?:\.\d+)?\s?[KM])(?:[- ]token)?\s+context/i);
  const params = text.match(/\b(\d+(?:\.\d+)?\s?[BT])(?:[- ]parameters?|\s+params)\b/i);
  return {
    params: params ? params[1].replace(/\s/, "").toUpperCase() : null,
    context: ctx ? ctx[1].replace(/\s/, "").toUpperCase() : null,
    modalities: null,
    open_weights: OPEN.test(text) ? true : null,
  };
}

export function extract(item) {
  const title = item.title.replace(/\s+-\s+[^-]+$/, ""); // drop " - Publisher" suffix from Google News
  const text = `${title} ${item.snippet || ""}`;
  const found = new Map();
  for (const [company, re] of COMPILED) {
    for (const m of title.matchAll(re)) {
      const name = tidy(m[0]);
      // Need a version number; skip bare family names and long-retired models.
      if (name.length < 3 || !/\d/.test(name) || /^GPT-?[1-4](?:\b|o|\.)/i.test(name)) continue;
      found.set(name.toLowerCase(), { name, company });
    }
  }
  if (!found.size) return { relevant: false, tags: [], models: [] };

  let status = null, confidence = null;
  if (RUMOR.test(title)) { status = "rumored"; confidence = /reportedly|sources say|insiders?/i.test(title) ? "medium" : "low"; }
  else if (RELEASED.test(title)) status = "released";
  else if (ANNOUNCED.test(title)) status = "announced";
  else if (OFFICIAL.has(item.source)) status = "released";

  const tags = [];
  if (status === "rumored") tags.push(/leak/i.test(title) ? "leak" : "rumor");
  if (status === "released") tags.push("release");
  if (status === "announced") tags.push("announcement");
  if (BENCH.test(title)) tags.push("benchmark");
  if (OPEN.test(text)) tags.push("open-weights");

  // Only create/advance model records when the headline signals an event about them.
  const specs = specsFrom(text);
  const models = status
    ? [...found.values()].map((f) => ({ ...f, status, confidence, summary: title, specs }))
    : [];
  return { relevant: true, tags, models, mentions: [...found.values()].map((f) => f.name) };
}
