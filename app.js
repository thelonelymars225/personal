const DAY = 86400000;
const WINDOW = 90;

// Leaderboards worth checking when a new model lands. `match` links scores found in the news to them.
const BENCHMARKS = [
  { group: "Overall", name: "LMArena", url: "https://lmarena.ai/leaderboard", match: /\b(lm)?arena\b|\belo\b/i,
    what: "People compare two anonymous models side by side and vote. The ranking shows which models people prefer in practice." },
  { group: "Overall", name: "Artificial Analysis", url: "https://artificialanalysis.ai/leaderboards/models", match: /artificial analysis|intelligence index/i,
    what: "One table for quality, speed and price across most models. Good for a quick comparison of a new release." },
  { group: "Overall", name: "LiveBench", url: "https://livebench.ai/", match: /livebench/i,
    what: "Questions are replaced regularly, so models can't score well by having seen the answers in training." },
  { group: "Coding", name: "SWE-bench", url: "https://www.swebench.com/", match: /swe-?bench/i,
    what: "The model has to fix real issues from open-source GitHub projects. The standard coding benchmark." },
  { group: "Coding", name: "Terminal-Bench", url: "https://www.tbench.ai/", match: /terminal-?bench/i,
    what: "Tasks done in a command line, start to finish: building, debugging, setting up systems." },
  { group: "Coding", name: "Aider Polyglot", url: "https://aider.chat/docs/leaderboards/", match: /aider|polyglot/i,
    what: "Hard coding exercises in six programming languages, testing whether a model can edit code correctly." },
  { group: "Reasoning", name: "ARC-AGI", url: "https://arcprize.org/leaderboard", match: /arc-?agi/i,
    what: "Visual puzzles that are easy for people and need reasoning the model can't memorise. Also shows cost per task." },
  { group: "Reasoning", name: "Humanity's Last Exam", url: "https://lastexam.ai/", match: /humanity'?s last exam|\bHLE\b/i,
    what: "Thousands of expert-written questions across many fields, built to be hard for current models." },
  { group: "Reasoning", name: "FrontierMath", url: "https://epoch.ai/frontiermath", match: /frontier ?math/i,
    what: "Original research-level maths problems that take specialists hours or days to solve." },
  { group: "Agents", name: "METR time horizons", url: "https://metr.org/time-horizons/", match: /\bMETR\b|time horizon/i,
    what: "How long a task a model can finish on its own, measured by how long the task takes a skilled person." },
];

const state = { tab: "models", q: "", status: "all", company: "", days: WINDOW, sort: "new", open: new Set() };
let MODELS = [], NEWS = [], BY_ID = {};

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const safeUrl = (u) => (/^https?:\/\//i.test(u || "") ? u : "#");
const fmtDay = (d) => new Date(d).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const cleanTitle = (t) => String(t).replace(/\s+-\s+[^-]{2,40}$/, "");
const ago = (iso) => {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} d ago`;
};
const today = () => Math.floor(Date.now() / DAY) * DAY; // UTC midnight
const daysAgo = (day) => Math.round((today() - Date.parse(day)) / DAY);

async function load() {
  try {
    const [m, n] = await Promise.all([
      fetch("data/models.json", { cache: "no-store" }).then((r) => r.json()),
      fetch("data/news.json", { cache: "no-store" }).then((r) => r.json()),
    ]);
    MODELS = (m.models || []).filter((x) => daysAgo(x.last_seen) <= WINDOW);
    NEWS = (n.items || []).filter((x) => daysAgo(x.date.slice(0, 10)) <= WINDOW);
    BY_ID = Object.fromEntries(MODELS.map((x) => [x.id, x]));
    if (m.updated) $("#updated").textContent = `Updated ${ago(m.updated)}`;
  } catch {
    $("#lede").textContent = "The data didn't load. Refresh the page to try again.";
    return;
  }
  const c = (s) => MODELS.filter((x) => x.status === s).length;
  $("#lede").innerHTML = `Since ${fmtDay(today() - WINDOW * DAY)}: <b>${c("released")}</b> models released, <b>${c("announced")}</b> announced and <b>${c("rumored")}</b> rumored.`;
  const companies = [...new Set(MODELS.map((x) => x.company).filter((x) => x && x !== "Unknown"))].sort((a, b) => a.localeCompare(b));
  $("#company").insertAdjacentHTML("beforeend", companies.map((x) => `<option>${esc(x)}</option>`).join(""));
  const hash = location.hash.slice(1);
  if (["news", "benchmarks"].includes(hash)) state.tab = hash;
  renderBenchmarks();
  render();
  const sc = $("#chart-scroll");
  sc.scrollLeft = sc.scrollWidth;
}

const matches = (hay) => !state.q || hay.toLowerCase().includes(state.q.toLowerCase());
const passes = (m, ignoreStatus) =>
  daysAgo(m.last_seen) <= state.days &&
  (ignoreStatus || state.status === "all" || m.status === state.status) &&
  (!state.company || m.company === state.company) &&
  matches(`${m.name} ${m.company} ${m.summary}`);

function visibleModels() {
  const list = MODELS.filter((m) => passes(m));
  if (state.sort === "coverage") list.sort((a, b) => b.sources.length - a.sources.length);
  else if (state.sort === "name") list.sort((a, b) => a.name.localeCompare(b.name));
  else list.sort((a, b) => b.last_seen.localeCompare(a.last_seen));
  return list;
}

function visibleNews() {
  return NEWS.filter((n) => {
    if (daysAgo(n.date.slice(0, 10)) > state.days) return false;
    const ms = (n.models || []).map((id) => BY_ID[id]).filter(Boolean);
    if (state.company && !ms.some((m) => m.company === state.company)) return false;
    if (state.status !== "all" && !ms.some((m) => m.status === state.status)) return false;
    return matches(`${n.title} ${n.source} ${ms.map((m) => m.name + " " + m.company).join(" ")}`);
  });
}

// ---------- timeline ----------
function renderTimeline() {
  const start = today() - (WINDOW - 1) * DAY;
  const idx = (m) => Math.min(WINDOW - 1, Math.max(0, Math.round((Date.parse(m.first_seen) - start) / DAY)));
  let bin = 1, cols;
  for (; bin <= 6; bin++) {
    cols = Array.from({ length: Math.ceil(WINDOW / bin) }, () => []);
    for (const m of MODELS) cols[Math.floor(idx(m) / bin)].push(m);
    if (Math.max(...cols.map((c) => c.length)) <= 10) break;
  }
  const order = { released: 0, announced: 1, rumored: 2 };
  $("#columns").innerHTML = cols.map((c) => `<div class="col">${c
    .sort((a, b) => order[a.status] - order[b.status])
    .map((m) => `<button class="dot ${esc(m.status)}${passes(m) ? "" : " dim"}" data-id="${esc(m.id)}" title="${esc(m.name)} (${esc(m.status)}, ${fmtDay(m.first_seen)})" aria-label="${esc(m.name)}, ${esc(m.status)}, ${fmtDay(m.first_seen)}"><i></i></button>`)
    .join("")}</div>`).join("");
  const marks = [];
  for (let d = 0; d < WINDOW; d++) {
    const t = new Date(start + d * DAY);
    if (t.getUTCDate() === 1 && d < WINDOW - 8) marks.push(`<span style="left:${(d / WINDOW) * 100}%">${t.toLocaleDateString(undefined, { month: "long", timeZone: "UTC" })}</span>`);
  }
  $("#axis").innerHTML = marks.join("") + `<span class="end">Today</span>`;
}

// ---------- models ----------
function fact(label, v) {
  if (Array.isArray(v)) v = v.join(", ");
  if (typeof v === "boolean") v = v ? "Yes" : "No";
  return `<dt>${label}</dt><dd>${v == null || v === "" ? '<span class="unknown">Not reported</span>' : esc(v)}</dd>`;
}

function scoreList(m) {
  if (!m.benchmarks?.length) return "";
  return `<h3>Benchmark scores reported</h3><ul class="scores">${m.benchmarks.map((b) => {
    const known = BENCHMARKS.find((k) => k.match.test(b.name));
    const name = known ? `<a href="${esc(known.url)}" target="_blank" rel="noopener noreferrer">${esc(b.name)}</a>` : esc(b.name);
    const src = b.url ? ` <a class="src" style="display:inline" href="${esc(safeUrl(b.url))}" target="_blank" rel="noopener noreferrer">source</a>` : "";
    return `<li>${name}: <b>${esc(b.score)}</b>${src}</li>`;
  }).join("")}</ul>`;
}

function modelRow(m) {
  const s = m.specs || {};
  const open = state.open.has(m.id);
  const company = m.company && m.company !== "Unknown" ? m.company : "";
  const status = m.status === "rumored" && m.confidence ? `Rumored, ${m.confidence} confidence` : cap(m.status);
  return `<article class="model${open ? " open" : ""}" id="m-${esc(m.id)}">
    <button class="model-head" aria-expanded="${open}" data-id="${esc(m.id)}">
      <i class="mark ${esc(m.status)}"></i>
      <span><span class="name">${esc(m.name)}</span><span class="company">${esc(company)}</span></span>
      <span class="summary">${esc(m.summary)}</span>
      <span class="when"><span class="status ${esc(m.status)}">${esc(status)}</span>${fmtDay(m.last_seen)}</span>
    </button>
    <div class="model-body">
      <div>
        <h3>What's known</h3>
        <dl class="facts">
          ${fact("Parameters", s.params)}${fact("Context", s.context)}
          ${fact("Works with", s.modalities)}${fact("Open weights", s.open_weights)}
          <dt>First seen</dt><dd>${fmtDay(m.first_seen)}</dd>
        </dl>
        ${scoreList(m)}
      </div>
      <div>
        <h3>${m.sources.length} source${m.sources.length === 1 ? "" : "s"}</h3>
        <ul class="sources">${m.sources.map((x) => `<li><a href="${esc(safeUrl(x.url))}" target="_blank" rel="noopener noreferrer">${esc(cleanTitle(x.title))}</a><span class="src">${esc(x.source)}, ${fmtDay(x.date)}</span></li>`).join("")}</ul>
      </div>
    </div>
  </article>`;
}

function grouped(items, keyOf, rowOf) {
  const groups = new Map();
  for (const it of items) {
    const k = keyOf(it);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(it);
  }
  return [...groups].map(([k, list]) => `${k ? `<h2 class="group-title">${k}</h2>` : ""}<div class="list">${list.map(rowOf).join("")}</div>`).join("");
}

const ageGroup = (day) => {
  const d = daysAgo(day);
  return d <= 7 ? "Past 7 days" : d <= 30 ? "Earlier this month" : "Older";
};

// ---------- news ----------
function newsRow(n) {
  const chips = [
    ...(n.models || []).filter((id) => BY_ID[id]).map((id) => `<button class="chip" data-id="${esc(id)}">${esc(BY_ID[id].name)}</button>`),
    ...(n.tags || []).map((t) => `<span class="chip ${esc(t)}">${esc(cap(t).replace("-", " "))}</span>`),
  ];
  return `<div class="row">
    <div><a class="title" href="${esc(safeUrl(n.url))}" target="_blank" rel="noopener noreferrer">${esc(cleanTitle(n.title))}</a><span class="src">${esc(n.source)}</span></div>
    ${chips.length ? `<div class="chips">${chips.join("")}</div>` : ""}
  </div>`;
}

// ---------- benchmarks ----------
function renderBenchmarks() {
  $("#benchmarks").innerHTML =
    `<p class="bench-intro">Ten leaderboards that people check when a new model comes out. Each one opens the live ranking on the benchmark's own site.</p>` +
    grouped(BENCHMARKS, (b) => b.group, (b) => `<div class="bench"><a href="${esc(b.url)}" target="_blank" rel="noopener noreferrer">
      <h3>${esc(b.name)}</h3><p>${esc(b.what)}</p><span class="go">Open the leaderboard</span></a></div>`)
      .replaceAll('class="list"', 'class="bench-grid"');
}

function render() {
  const models = visibleModels();
  const news = visibleNews();
  const pool = MODELS.filter((m) => passes(m, true));
  for (const b of $$("#status button")) {
    const n = b.dataset.v === "all" ? pool.length : pool.filter((m) => m.status === b.dataset.v).length;
    b.innerHTML = `${cap(b.dataset.v)}<small>${n}</small>`;
  }
  $("#count-models").textContent = models.length;
  $("#count-news").textContent = news.length;
  $$(".tabs button").forEach((b) => b.setAttribute("aria-selected", b.dataset.tab === state.tab));
  renderTimeline();

  const tab = state.tab;
  $("#controls").hidden = tab === "benchmarks";
  $("#sort").hidden = tab !== "models";
  $("#benchmarks").hidden = tab !== "benchmarks";
  $("#models").hidden = tab !== "models" || !models.length;
  $("#news").hidden = tab !== "news" || !news.length;
  if (tab === "models") $("#models").innerHTML = grouped(models, (m) => (state.sort === "new" ? ageGroup(m.last_seen) : ""), modelRow);
  if (tab === "news") $("#news").innerHTML = grouped(news, (n) => fmtDay(n.date), newsRow);
  const count = tab === "models" ? models.length : tab === "news" ? news.length : 1;
  $("#empty").hidden = count > 0;
  $("#empty").textContent = MODELS.length || NEWS.length
    ? "Nothing matches. Clear the search or widen the filters."
    : "No models yet. The first update is on its way.";
}

function showModel(id) {
  const m = BY_ID[id];
  if (!m) return;
  if (!passes(m)) {
    Object.assign(state, { q: "", status: "all", company: "", days: WINDOW });
    $("#q").value = ""; $("#company").value = "";
    $$("#status button").forEach((b) => b.classList.toggle("on", b.dataset.v === "all"));
    $$("#window button").forEach((b) => b.classList.toggle("on", b.dataset.v === String(WINDOW)));
  }
  state.tab = "models";
  state.open.add(id);
  history.replaceState(null, "", "#");
  render();
  const el = document.getElementById(`m-${id}`);
  el.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  el.classList.add("flash");
  el.querySelector(".model-head").focus({ preventScroll: true });
}

// ---------- events ----------
$$(".tabs button").forEach((b) => b.addEventListener("click", () => {
  state.tab = b.dataset.tab;
  history.replaceState(null, "", state.tab === "models" ? "#" : `#${state.tab}`);
  render();
}));
for (const id of ["status", "window"]) {
  $("#" + id).addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    $$(`#${id} button`).forEach((x) => x.classList.toggle("on", x === b));
    if (id === "status") state.status = b.dataset.v; else state.days = +b.dataset.v;
    render();
  });
}
$("#q").addEventListener("input", (e) => { state.q = e.target.value.trim(); render(); });
$("#company").addEventListener("change", (e) => { state.company = e.target.value; render(); });
$("#sort").addEventListener("change", (e) => { state.sort = e.target.value; render(); });
$("#columns").addEventListener("click", (e) => { const d = e.target.closest(".dot"); if (d) showModel(d.dataset.id); });
$("#news").addEventListener("click", (e) => { const c = e.target.closest("button.chip"); if (c) showModel(c.dataset.id); });
$("#models").addEventListener("click", (e) => {
  const head = e.target.closest(".model-head");
  if (!head) return;
  const id = head.dataset.id;
  state.open.has(id) ? state.open.delete(id) : state.open.add(id);
  const open = state.open.has(id);
  head.parentElement.classList.toggle("open", open);
  head.setAttribute("aria-expanded", open);
});

load();
