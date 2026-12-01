const DAY = 86400000;
const state = { tab: "models", q: "", status: "all", company: "", days: 90, open: new Set() };
let MODELS = [], NEWS = [];

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const safeUrl = (u) => (/^https?:\/\//i.test(u || "") ? u : "#");
const fmtDay = (d) => new Date(d).toLocaleDateString(undefined, { month: "short", day: "numeric" });
const ago = (iso) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (m < 60) return `${m}m ago`;
  if (m < 1440) return `${Math.round(m / 60)}h ago`;
  return `${Math.round(m / 1440)}d ago`;
};

async function load() {
  try {
    const [m, n] = await Promise.all([
      fetch("data/models.json", { cache: "no-store" }).then((r) => r.json()),
      fetch("data/news.json", { cache: "no-store" }).then((r) => r.json()),
    ]);
    MODELS = m.models || [];
    NEWS = n.items || [];
    if (m.updated) $("#updated").textContent = `updated ${ago(m.updated)}`;
  } catch (e) {
    $("#range").textContent = "Couldn't load data.";
    return;
  }
  const from = new Date(Date.now() - 90 * DAY);
  $("#range").textContent = `AI model releases, announcements & rumors · ${fmtDay(from)} – ${fmtDay(Date.now())}`;
  const companies = [...new Set(MODELS.map((m) => m.company))].sort((a, b) => a.localeCompare(b));
  $("#company").insertAdjacentHTML("beforeend", companies.map((c) => `<option>${esc(c)}</option>`).join(""));
  render();
}

const inWindow = (day) => Date.parse(day) >= Date.now() - state.days * DAY;
const matches = (hay) => !state.q || hay.toLowerCase().includes(state.q.toLowerCase());

function visibleModels(ignoreStatus = false) {
  return MODELS.filter((m) =>
    inWindow(m.last_seen) &&
    (ignoreStatus || state.status === "all" || m.status === state.status) &&
    (!state.company || m.company === state.company) &&
    matches(`${m.name} ${m.company} ${m.summary}`));
}

function visibleNews() {
  const byId = Object.fromEntries(MODELS.map((m) => [m.id, m]));
  return NEWS.filter((n) => {
    if (!inWindow(n.date)) return false;
    const ms = (n.models || []).map((id) => byId[id]).filter(Boolean);
    if (state.company && !ms.some((m) => m.company === state.company)) return false;
    if (state.status !== "all" && !ms.some((m) => m.status === state.status)) return false;
    return matches(`${n.title} ${n.source} ${ms.map((m) => m.name + " " + m.company).join(" ")}`);
  });
}

function specRow(label, v) {
  if (Array.isArray(v)) v = v.join(", ");
  if (typeof v === "boolean") v = v ? "Yes" : "No";
  return `<dt>${label}</dt><dd>${v == null || v === "" ? '<span class="unk">unknown</span>' : esc(v)}</dd>`;
}

function modelCard(m) {
  const s = m.specs || {};
  const conf = m.status === "rumored" && m.confidence ? ` · ${esc(m.confidence)} confidence` : "";
  const when = m.first_seen === m.last_seen ? fmtDay(m.last_seen) : `${fmtDay(m.first_seen)} → ${fmtDay(m.last_seen)}`;
  return `<article class="card${state.open.has(m.id) ? " open" : ""}" tabindex="0" data-id="${esc(m.id)}" aria-expanded="${state.open.has(m.id)}">
    <div class="card-head">
      <div><h2>${esc(m.name)}</h2><div class="company">${esc(m.company)}</div></div>
      <span class="badge ${esc(m.status)}">${esc(m.status)}</span>
    </div>
    ${m.summary ? `<p class="summary">${esc(m.summary)}</p>` : ""}
    <div class="meta"><span>${when}</span><span>· ${m.sources.length} source${m.sources.length === 1 ? "" : "s"}${conf}</span></div>
    <div class="details">
      <dl class="specs">
        ${specRow("Parameters", s.params)}${specRow("Context", s.context)}
        ${specRow("Modalities", s.modalities)}${specRow("Open weights", s.open_weights)}
      </dl>
      <ul class="sources">${m.sources.map((x) => `<li><a href="${esc(safeUrl(x.url))}" target="_blank" rel="noopener noreferrer">${esc(x.title)}</a><span class="src">${esc(x.source)} · ${fmtDay(x.date)}</span></li>`).join("")}</ul>
    </div>
  </article>`;
}

function newsRow(n) {
  const byId = Object.fromEntries(MODELS.map((m) => [m.id, m]));
  const chips = [
    ...(n.models || []).filter((id) => byId[id]).map((id) => `<button class="chip model" data-model="${esc(byId[id].name)}">${esc(byId[id].name)}</button>`),
    ...(n.tags || []).map((t) => `<span class="chip ${esc(t)}">${esc(t)}</span>`),
  ];
  return `<div class="row">
    <time datetime="${esc(n.date)}">${fmtDay(n.date)}</time>
    <div>
      <a class="title" href="${esc(safeUrl(n.url))}" target="_blank" rel="noopener noreferrer">${esc(n.title)}</a><span class="src">${esc(n.source)}</span>
      ${chips.length ? `<div class="chips">${chips.join("")}</div>` : ""}
    </div>
  </div>`;
}

function render() {
  const models = visibleModels();
  const news = visibleNews();
  const all = visibleModels(true);
  for (const b of document.querySelectorAll("#status button")) {
    const n = b.dataset.v === "all" ? all.length : all.filter((m) => m.status === b.dataset.v).length;
    b.innerHTML = `${b.dataset.v[0].toUpperCase() + b.dataset.v.slice(1)}<small>${n}</small>`;
  }
  $("#count-models").textContent = models.length;
  $("#count-news").textContent = news.length;

  const isModels = state.tab === "models";
  $("#models").hidden = !isModels;
  $("#news").hidden = isModels;
  $("#models").innerHTML = isModels ? models.map(modelCard).join("") : "";
  $("#news").innerHTML = isModels ? "" : news.map(newsRow).join("");
  const count = isModels ? models.length : news.length;
  $("#news").hidden = isModels || !count;
  $("#empty").hidden = count > 0;
  $("#empty").textContent = MODELS.length || NEWS.length ? "Nothing matches these filters." : "No data yet. The first update runs shortly.";
}

// ---- events ----
document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => {
  state.tab = b.dataset.tab;
  document.querySelectorAll(".tabs button").forEach((x) => x.setAttribute("aria-selected", x === b));
  render();
}));
for (const id of ["status", "window"]) {
  $("#" + id).addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    $("#" + id).querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
    if (id === "status") state.status = b.dataset.v; else state.days = +b.dataset.v;
    render();
  });
}
$("#q").addEventListener("input", (e) => { state.q = e.target.value.trim(); render(); });
$("#company").addEventListener("change", (e) => { state.company = e.target.value; render(); });

const toggleCard = (card) => {
  const id = card.dataset.id;
  state.open.has(id) ? state.open.delete(id) : state.open.add(id);
  card.classList.toggle("open");
  card.setAttribute("aria-expanded", state.open.has(id));
};
$("#models").addEventListener("click", (e) => {
  if (e.target.closest("a")) return;
  const card = e.target.closest(".card");
  if (card) toggleCard(card);
});
$("#models").addEventListener("keydown", (e) => {
  const card = e.target.closest(".card");
  if (card && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); toggleCard(card); }
});
$("#news").addEventListener("click", (e) => {
  const chip = e.target.closest(".chip.model");
  if (!chip) return;
  state.q = chip.dataset.model;
  $("#q").value = state.q;
  document.querySelector('.tabs button[data-tab="models"]').click();
});

load();
