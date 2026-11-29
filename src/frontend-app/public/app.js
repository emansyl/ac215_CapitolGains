// Report page front end. Every number comes from GET /api/report/:ticker, which data-processor computed from
// SEC XBRL data and House PTR filings in plain Python (no model). The Ask box sends the open ticker along.
const DEFAULT_TICKER = "AAPL";
let current = null; // the report on the page
const $ = (id) => document.getElementById(id);

// Build a DOM element from an HTML string. Only used for our own markup; text from the API is set with textContent.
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
  return `<svg viewBox="0 0 ${width} ${height}" style="width:${width}px"><polyline points="${points}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

function trendChart({ years, revenue, margin }, width = 320, height = 180) {
  if (!revenue.length) return `<p class="muted">No revenue data.</p>`;
  const max = Math.max(...revenue), slot = width / years.length, bottom = height - 20;
  const bars = revenue.map((v, i) => {
    const h = (v / max) * (bottom - 10);
    return `<rect x="${i * slot + slot * 0.2}" y="${bottom - h}" width="${slot * 0.6}" height="${h}" rx="3" fill="${i === revenue.length - 1 ? "#3b46f1" : "#dfe2ff"}"/>
            <text x="${i * slot + slot / 2}" y="${height - 4}" font-size="11" text-anchor="middle" fill="#6b7084">${years[i]}</text>`;
  });
  const ys = scale(margin, bottom - 10, 10);
  const pts = ys.map((y, i) => [i * slot + slot / 2, y]);
  const line = `<polyline points="${pts.map((p) => p.join(",")).join(" ")}" fill="none" stroke="#7b5cff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;
  const dots = pts.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="3.5" fill="#fff" stroke="#7b5cff" stroke-width="2"/>`).join("");
  return `<svg viewBox="0 0 ${width} ${height}">${bars.join("")}${line}${dots}</svg>
          <p class="muted">Bars: revenue. Line: net margin. Source: SEC XBRL.</p>`;
}

// ---------- Render the report ----------

function text(tag, value, className) {
  return Object.assign(document.createElement(tag), { textContent: value ?? "", className: className || "" });
}

function link(label, href) {
  return href ? Object.assign(document.createElement("a"), { href, target: "_blank", textContent: label }) : text("span", label);
}

function renderReport(r) {
  current = r;
  $("report-title").textContent = `${r.company} (${r.ticker})  |  10-K ${r.fiscal_year}  |  data snapshot ${r.data_version}`;

  $("kpis").replaceChildren(...r.kpis.map((k) => {
    const card = html(`<div class="card kpi"><div class="label"></div><div class="row"><span class="value"></span>${sparkline(k.series)}</div><div class="muted"></div></div>`);
    card.querySelector(".label").textContent = `${k.label} (${k.fy})`;
    card.querySelector(".value").textContent = k.value;
    card.querySelector(".muted").textContent = k.change ? `${k.change} vs prior year` : "no comparable prior year";
    return card;
  }));

  const rev = r.series.revenue, margins = Object.fromEntries(r.series.net_margin.map((p) => [p.end, p.value]));
  $("trend-chart").innerHTML = trendChart({ years: rev.map((p) => p.fy.replace("FY20", "FY")), revenue: rev.map((p) => p.value / 1e9),
                                            margin: rev.map((p) => margins[p.end] ?? 0) });

  $("flags").replaceChildren(...(r.flags.length ? r.flags.map((f) => text("li", f)) : [text("li", "No year-over-year declines in the last 5 fiscal years.", "muted")]));

  $("sources").replaceChildren(
    text("li", "").appendChild(link("[1] SEC XBRL company facts", r.sources.xbrl)).parentNode,
    text("li", "").appendChild(link(`[2] 10-K ${r.fiscal_year}`, r.sources.ten_k)).parentNode,
    text("li", `[3] ${r.trades.length} House PTR trades`),
  );

  const rows = (trades) => trades.map((t) => {
    const tr = document.createElement("tr");
    [t.trade_date, t.member, t.type, t.amount, t.days_to_disclose].forEach((v) => tr.appendChild(text("td", v)));
    const kind = /^(P\b|Buy|Purchase)/i.test(t.type) ? "buy" : /^(S\b|Sell|Sale)/i.test(t.type) ? "sell" : "";
    tr.children[2].replaceChildren(text("span", t.type, `pill ${kind}`.trim()));
    const late = tr.children[4];
    if (t.days_to_disclose > 45) late.classList.add("late"); // the STOCK Act allows 45 days
    tr.appendChild(document.createElement("td")).appendChild(link("PTR", t.source_url));
    return tr;
  });
  $("trades").replaceChildren(...rows(r.trades.slice(0, 8)));
  $("trades-note").textContent = r.trades.length ? `${r.trades.length} trades in the pulled House reports${r.trades.length > 8 ? ", newest 8 shown (all on the Congress tab)" : ""}. Over 45 days to disclose is marked.` : "No House trades for this ticker in the pulled reports.";
  $("all-trades").replaceChildren(...rows(r.trades));
  $("congress-note").textContent = "Loading matched House trades...";
  loadMatchedTrades(r.ticker, rows);

  // Financials tab: every year and metric behind the cards.
  const keys = ["revenue", "net_income", "net_margin", "operating_cash_flow", "eps_diluted"];
  const years = [...new Set(keys.flatMap((k) => r.series[k].map((p) => p.fy)))].sort();
  const head = document.createElement("tr");
  ["", ...years].forEach((y) => head.appendChild(text("th", y)));
  $("financials").replaceChildren(head, ...keys.map((k) => {
    const tr = document.createElement("tr");
    tr.appendChild(text("td", r.labels[k]));
    const byYear = Object.fromEntries(r.series[k].map((p) => [p.fy, p.value]));
    years.forEach((y) => tr.appendChild(text("td", y in byYear ? formatValue(k, byYear[y]) : "-")));
    return tr;
  }));
}

function formatValue(key, v) {
  if (key === "net_margin") return `${v.toFixed(1)}%`;
  if (key === "eps_diluted") return `$${v.toFixed(2)}`;
  return `$${(v / 1e9).toFixed(1)}B`;
}

async function loadReport(ticker) {
  $("report-error").textContent = "";
  try {
    const resp = await fetch(`/api/report/${encodeURIComponent(ticker)}`);
    const data = await resp.json();
    if (!resp.ok) {
      $("report-error").textContent = data.tickers ? `${data.error} Try ${data.tickers.join(", ")}.` : data.error;
      return;
    }
    renderReport(data);
  } catch {
    $("report-error").textContent = "Couldn't load the report. Is the frontend-app container running?";
  }
}

// ---------- Tabs ----------

document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t === tab));
    document.querySelectorAll(".panel").forEach((p) => p.classList.toggle("hidden", p.id !== `tab-${tab.dataset.tab}`));
    if (tab.dataset.tab === "ask") $("ask-input").focus();
  });
});

// ---------- Ticker search ----------

$("ticker-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const ticker = $("ticker-input").value.trim().toUpperCase();
  if (ticker) loadReport(ticker);
});

// ---------- Ask box: 5 closest chunks for the ticker + its exact numbers, then Gemma answers citing them ----------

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
      body: JSON.stringify({ query: $("ask-input").value, ticker: current?.ticker }),
    });
    const data = await resp.json();
    results.replaceChildren();
    // Answers and passages come from the model and the database, so they are set with textContent, never innerHTML.
    if (data.answer || data.trade_summary) {
      const div = html(`<div class="answer"><div class="meta"></div><p class="trade-summary"></p><div></div></div>`);
      const scope = data.tickers?.length ? `${data.tickers.join(" + ")} sources only` : "all companies";
      const who = data.trade_summary ? `trade stats computed from the trade-matcher; text by ${data.model}` : data.model;
      div.children[0].textContent = `Answer (${who}, ${scope}, data snapshot ${data.data_version})`;
      div.children[1].textContent = data.trade_summary || "";
      div.children[1].hidden = !data.trade_summary;
      div.children[2].textContent = data.answer || "";
      results.appendChild(div);
    }
    if (data.error) results.appendChild(Object.assign(document.createElement("p"), { className: "muted", textContent: data.error }));
    if (data.facts) {
      const div = html(`<details class="result"><summary class="meta"></summary><pre></pre></details>`);
      div.children[0].textContent = "[F] exact numbers given to the model (computed from SEC XBRL and House PTRs, not by the model)";
      div.children[1].textContent = data.facts;
      results.appendChild(div);
    }
    (data.results || []).forEach((r, i) => {
      const div = html(`<div class="result"><div class="meta"></div><div></div></div>`);
      div.children[0].textContent = `[${i + 1}] ${r.doc_type} ${r.ticker || ""} ${r.section || ""} · ${r.source} · similarity ${r.similarity.toFixed(2)}`;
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

loadReport(DEFAULT_TICKER);

// MS3: if the trade-matcher API is up, the Congress tab lists every trade its model matched to this ticker,
// across all House PTRs since 2025. Unsure matches stay in the list but are marked, never shown as fact.
const TXN = { P: "Buy", S: "Sell", "S (partial)": "Sell (partial)", E: "Exchange" };
async function loadMatchedTrades(ticker, rows) {
  try {
    const resp = await fetch(`/api/trades/${ticker}`);
    if (!resp.ok) throw new Error("trade-matcher unavailable");
    const body = await resp.json();
    if (current?.ticker !== ticker) return; // an older request must not replace the newly selected company
    if (!body.predictions_version) throw new Error("predictions not loaded");
    if (!body.count) {
      $("all-trades").replaceChildren();
      $("congress-note").textContent = `No matched House trades for ${ticker} in the loaded predictions.`;
      return;
    }
    const trades = body.trades.map((t) => ({ trade_date: t.trade_date, member: t.member, type: TXN[t.txn_type] || t.txn_type,
      amount: t.amount_range, days_to_disclose: t.days_to_disclose, source_url: t.filing_url, unsure: t.unsure, method: t.method,
      ocr: t.ocr }));
    const trs = rows(trades);
    trs.forEach((tr, i) => {
      if (trades[i].unsure) { tr.classList.add("unsure"); tr.title = "Matched by name, not by a printed ticker: check the PTR"; tr.children[1].textContent += " (?)"; }
      if (trades[i].ocr) { // scanned paper PTR: type and amount are tick boxes OCR doesn't read
        tr.children[2].replaceChildren(text("span", "scanned", "pill"));
        tr.children[3].textContent = "see PTR";
        tr.title = (tr.title ? tr.title + ". " : "") + "Read by OCR from a scanned paper PTR";
      }
    });
    $("all-trades").replaceChildren(...trs);
    const unsure = trades.filter((t) => t.unsure).length, scanned = trades.filter((t) => t.ocr).length;
    $("congress-note").textContent = `${body.count} trades matched by the trade-matcher model across all House reports since 2025` +
      (unsure ? `, ${unsure} marked (?) are uncertain matches` : "") +
      (scanned ? `; ${scanned} were read by OCR from scanned paper PTRs (type and amount: see the PTR).` : ".");
  } catch {
    if (current?.ticker === ticker) {
      $("congress-note").textContent = "Trade matcher unavailable; showing trades from this report.";
    }
  }
}
