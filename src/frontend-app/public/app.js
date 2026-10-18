// Report page front end. Everything in PLACEHOLDER is fake sample data matching the MS1 sketch;
// later it gets replaced by a call to a report API (see TODO.md). Only the Ask box is live today.
const PLACEHOLDER = {
  company: "ACME Corp", ticker: "ACME", filing: "10-K FY2025", updated: "Oct 2026",
  kpis: [
    { label: "Revenue", value: "$12.4B", change: "+8%", series: [9.1, 9.8, 10.6, 11.5, 12.4] },
    { label: "Op. margin", value: "18.2%", change: "+1.1 pts", series: [15.9, 16.4, 16.1, 17.1, 18.2] },
    { label: "Free cash flow", value: "$1.9B", change: "+12%", series: [1.2, 1.4, 1.5, 1.7, 1.9] },
    { label: "Debt / equity", value: "0.64", change: "-0.08", series: [0.81, 0.77, 0.75, 0.72, 0.64] },
  ],
  trend: { years: ["FY21", "FY22", "FY23", "FY24", "FY25"], revenue: [9.1, 9.8, 10.6, 11.5, 12.4], margin: [15.9, 16.4, 16.1, 17.1, 18.2] },
  summary: [
    { heading: null, text: "ACME sells industrial widgets and related software to manufacturers worldwide.", cite: 1 },
    { heading: "What changed in risk factors", text: "+ New risk on supply-chain concentration. − Removed risk on legacy product line.", cite: 2 },
    { heading: "Management's view", text: "Management credits pricing and mix for higher margins.", cite: 3 },
  ],
  sources: ["10-K, Item 1", "10-K, Item 1A", "10-K, Item 7", "House PTR (pdf)", "House PTR (pdf)", "House PTR (pdf)"],
  trades: [
    { date: "05/14/26", member: "Member A", type: "Buy", amount: "$15K-50K", days: 31, src: 4 },
    { date: "03/02/26", member: "Member B", type: "Sell", amount: "$1K-15K", days: 44, src: 5 },
    { date: "11/20/25", member: "Member A", type: "Buy", amount: "$50K-100K", days: 28, src: 6 },
  ],
  price: { series: [50, 52, 51, 55, 54, 58, 57, 60, 59, 63, 62, 64], tradeIndexes: [3, 7, 10] },
};

const $ = (id) => document.getElementById(id);

// Build a DOM element from an HTML string (only used with our own placeholder data, never user input).
function html(markup) {
  const t = document.createElement("template");
  t.innerHTML = markup.trim();
  return t.content.firstChild;
}

// ---------- Small SVG charts (no chart library) ----------

function scale(values, height, pad = 4) {
  const min = Math.min(...values), max = Math.max(...values);
  return values.map((v) => height - pad - ((v - min) / (max - min || 1)) * (height - 2 * pad));
}

function sparkline(values, width = 90, height = 30) {
  const ys = scale(values, height);
  const points = ys.map((y, i) => `${(i / (ys.length - 1)) * width},${y}`).join(" ");
  return `<svg viewBox="0 0 ${width} ${height}" style="width:${width}px"><polyline points="${points}" fill="none" stroke="currentColor" stroke-width="2"/></svg>`;
}

function trendChart({ years, revenue, margin }, width = 320, height = 180) {
  const max = Math.max(...revenue), slot = width / years.length, bottom = height - 20;
  const bars = revenue.map((v, i) => {
    const h = (v / max) * (bottom - 10);
    return `<rect x="${i * slot + slot * 0.2}" y="${bottom - h}" width="${slot * 0.6}" height="${h}" fill="#e5e7eb" stroke="#9ca3af"/>
            <text x="${i * slot + slot / 2}" y="${height - 4}" font-size="11" text-anchor="middle" fill="#6b7280">${years[i]}</text>`;
  });
  const ys = scale(margin, bottom - 10, 10);
  const pts = ys.map((y, i) => [i * slot + slot / 2, y]);
  const line = `<polyline points="${pts.map((p) => p.join(",")).join(" ")}" fill="none" stroke="#1f2328" stroke-width="2"/>`;
  const dots = pts.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="3.5" fill="#1f2328"/>`).join("");
  return `<svg viewBox="0 0 ${width} ${height}">${bars.join("")}${line}${dots}</svg>
          <p class="muted">Bars: revenue ($B). Line: operating margin.</p>`;
}

function priceChart({ series, tradeIndexes }, width = 800, height = 40) {
  const ys = scale(series, height);
  const x = (i) => (i / (series.length - 1)) * width;
  const line = `<polyline points="${ys.map((y, i) => `${x(i)},${y}`).join(" ")}" fill="none" stroke="#9ca3af" stroke-width="1.5"/>`;
  const dots = tradeIndexes.map((i) => `<circle cx="${x(i)}" cy="${ys[i]}" r="6" fill="#1f6feb"/>`).join("");
  return `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" style="height:${height}px">${line}${dots}</svg>`;
}

// ---------- Render the report ----------

function renderReport(r) {
  $("report-title").textContent = `${r.company} (${r.ticker})  |  ${r.filing}  |  updated ${r.updated}`;

  $("kpis").replaceChildren(...r.kpis.map((k) => html(
    `<div class="card kpi"><div class="label">${k.label}</div>
       <div class="row"><span class="value">${k.value}</span>${sparkline(k.series)}</div>
       <div class="muted">${k.change}</div></div>`)));

  $("trend-chart").innerHTML = trendChart(r.trend);

  $("summary").replaceChildren(...r.summary.flatMap((s) => [
    ...(s.heading ? [html(`<h4>${s.heading}</h4>`)] : []),
    html(`<p>${s.text} <a class="cite" href="#source-${s.cite}">[${s.cite}]</a></p>`),
  ]));

  $("sources").replaceChildren(...r.sources.map((s, i) => html(
    `<li id="source-${i + 1}"><a href="#">[${i + 1}] ${s}</a></li>`)));

  $("trades").replaceChildren(...r.trades.map((t) => html(
    `<tr><td>${t.date}</td><td>${t.member}</td><td>${t.type}</td><td>${t.amount}</td><td>${t.days}</td>
         <td><a href="#source-${t.src}">[${t.src}]</a></td></tr>`)));

  $("price-chart").innerHTML = priceChart(r.price);
}

// ---------- Tabs ----------

document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t === tab));
    document.querySelectorAll(".panel").forEach((p) => p.classList.toggle("hidden", p.id !== `tab-${tab.dataset.tab}`));
    if (tab.dataset.tab === "ask") $("ask-input").focus();
  });
});

// ---------- Ticker search (placeholder: only swaps the ticker in the title) ----------

$("ticker-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const ticker = $("ticker-input").value.trim().toUpperCase();
  if (ticker) renderReport({ ...PLACEHOLDER, company: ticker, ticker });
});

// ---------- Ask box: retrieve the 5 closest chunks from pgvector, then Gemma answers citing them ----------

$("ask-input").addEventListener("input", () => {
  $("ask-count").textContent = `${$("ask-input").value.length} / 500`;
});

$("ask-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const button = e.target.querySelector("button");
  const results = $("ask-results");
  button.disabled = true;
  results.textContent = "Searching and writing an answer (a few seconds on CPU)...";
  try {
    const resp = await fetch("/api/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: $("ask-input").value }),
    });
    const data = await resp.json();
    results.replaceChildren();
    // Answers and passages come from the model and the database, so they are set with textContent, never innerHTML.
    if (data.answer) {
      const div = html(`<div class="answer"><div class="meta"></div><div></div></div>`);
      div.children[0].textContent = `Answer (${data.model}, data snapshot ${data.data_version})`;
      div.children[1].textContent = data.answer;
      results.appendChild(div);
    }
    if (data.error) results.appendChild(Object.assign(document.createElement("p"), { className: "muted", textContent: data.error }));
    (data.results || []).forEach((r, i) => {
      const div = html(`<div class="result"><div class="meta"></div><div></div></div>`);
      div.children[0].textContent = `[${i + 1}] ${r.doc_type} ${r.ticker || ""} · ${r.source} · similarity ${r.similarity.toFixed(2)}`;
      if (r.source_url) {
        div.children[0].append(" · ", Object.assign(document.createElement("a"), { href: r.source_url, target: "_blank", textContent: "open source" }));
      }
      div.children[1].textContent = r.content;
      results.appendChild(div);
    });
  } catch {
    results.textContent = "Ask failed. Is the frontend-app container running?";
  }
  button.disabled = false;
});

renderReport(PLACEHOLDER);
