// Benchmark scores from Epoch AI's public data (CC BY 4.0, https://epoch.ai/benchmarks).
// The workflow downloads https://epoch.ai/data/benchmark_data.zip and unzips it;
// this module reads the CSVs for the few benchmarks shown on the site.
import { readFile } from "node:fs/promises";
import { join } from "node:path";

// Chosen because Epoch keeps them current for new frontier models.
export const MAIN_BENCHMARKS = [
  { key: "gpqa", file: "gpqa_diamond.csv", column: "Best score (across scorers)" },
  { key: "arc2", file: "arc_agi_2_external.csv", column: "Score" },
  { key: "fmath", file: "frontiermath_tiers_1_3_v2.csv", column: "Best score (across scorers)" },
  { key: "cursor", file: "cursorbench_external.csv", column: "Score" },
];

function parseCsv(text) {
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += ch;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const [head, ...body] = rows.filter((r) => r.length > 1);
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
}

const EFFORT = /_(minimal|low|medium|high|xhigh|max|unknown|none|thinking)$/i;
export const epochSlug = (version) =>
  version.replace(EFFORT, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

// Returns Map<modelSlug, { [benchKey]: { score, effort } }>, keeping each model's best score.
export async function loadEpochScores(dir) {
  const byModel = new Map();
  for (const b of MAIN_BENCHMARKS) {
    const rows = parseCsv(await readFile(join(dir, b.file), "utf8"));
    if (rows.length && !(b.column in rows[0])) throw new Error(`${b.file}: no column "${b.column}"`);
    for (const r of rows) {
      const score = parseFloat(r[b.column]);
      const version = r["Model version"];
      if (!version || !Number.isFinite(score)) continue;
      const id = epochSlug(version);
      const effort = (version.match(EFFORT) || [])[1] || null;
      const entry = byModel.get(id) || {};
      if (!entry[b.key] || score > entry[b.key].score) entry[b.key] = { score, effort };
      byModel.set(id, entry);
    }
  }
  return byModel;
}
