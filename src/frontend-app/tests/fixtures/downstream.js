// Test-only stand-in for frontend-app's HTTP dependencies, started by docker-compose.ci.yml. Never in the
// production image. It answers as:
//   - model-deploy:   POST /embed                      -> fixed 384-number vectors
//   - llm (Ollama):   POST /api/chat                   -> NDJSON stream of word chunks, then done:true
//   - trade-matcher:  GET /trades/:ticker, /members, /members/:id/trades, /activity (same shapes as trade_matcher/api.py)
// POST /__control switches failure modes (embedStatus, llmStatus, tradeStatus, predictionsReady, delayMs);
// GET /__state reads counters (generations).
const http = require("node:http");
const crypto = require("node:crypto");

const SNAPSHOT = "sha256:" + "f".repeat(64);
const PREDICTIONS = "ms4-fixture-v1";
const ANSWER = "Synthetic fixture answer: revenue increased from $100B to $110B [F] [1].";
const defaults = () => ({ embedStatus: 200, llmStatus: 200, tradeStatus: 200, predictionsReady: true, delayMs: 0, tokenDelayMs: 15, generations: 0 });
let state = defaults();

const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
const norm = (s) => (s ? String(s).toLowerCase().trim() : null);
const memberId = (name, district) => "m_" + sha(JSON.stringify(["v1", norm(name), norm(district)]));

// Four fictional members; districts ZZ-* do not exist.
const DISTRICT = { "Fixture Buyer": "ZZ-03", "Fixture Member One": "ZZ-01", "Fixture Member Two": "ZZ-02", "Fixture Scanned Member": null };
let ordinal = 0;
function trade(member, ticker, txn_type, extra = {}) {
  const row = {
    member, state_district: DISTRICT[member], member_id: memberId(member, DISTRICT[member]), ticker,
    asset_text: `${ticker} fixture common stock`, txn_type, trade_date: "2026-02-10", notification_date: "2026-02-20",
    days_to_disclose: 10, amount_range: "$1,001 - $15,000", owner: "Self", filing_url: "https://example.test/fixture-ptr",
    unsure: false, ocr: false, method: "explicit", ...extra,
  };
  row.row_id = "r_" + sha(JSON.stringify(row) + "#" + ordinal++);
  return row;
}
// MSFT: 2 sales, 1 purchase, 1 scanned row without a type; AAPL: 1 purchase; NVDA: none.
const ROWS = [
  trade("Fixture Buyer", "AAPL", "P", { trade_date: "2026-03-01" }),
  trade("Fixture Member One", "MSFT", "S"),
  trade("Fixture Member Two", "MSFT", "S (partial)", { trade_date: "2026-01-20" }),
  trade("Fixture Buyer", "MSFT", "P", { trade_date: "2026-02-01" }),
  trade("Fixture Scanned Member", "MSFT", null, { amount_range: null, owner: null, ocr: true, unsure: true, method: "model" }),
];
const KIND = { P: "buy", S: "sell", "S (partial)": "sell", E: "exchange" };
const kindOf = (r) => KIND[r.txn_type] || "unclear";
const zero = () => ({ buy: 0, sell: 0, exchange: 0, unclear: 0 });
const byDate = (a, b) => (b.trade_date || "").localeCompare(a.trade_date || "") || a.row_id.localeCompare(b.row_id);

function page(url, items, extra = {}) {
  const limit = Number(url.searchParams.get("limit") || 50), offset = Number(url.searchParams.get("offset") || 0);
  const slice = items.slice(offset, offset + limit);
  const ready = state.predictionsReady;
  return {
    ...extra, total: items.length, returned: slice.length, has_more: offset + slice.length < items.length, limit, offset,
    predictions_version: ready ? PREDICTIONS : null, snapshot_version: ready ? SNAPSHOT : null, slice,
  };
}
function members() {
  const groups = new Map();
  for (const r of ROWS) {
    const g = groups.get(r.member_id) || { id: r.member_id, name: r.member, state_district: r.state_district, trade_count: 0, latest_trade_date: null, buy_count: 0, sell_count: 0, exchange_count: 0, unclear_count: 0 };
    g.trade_count++;
    g[kindOf(r) + "_count"]++;
    if (r.trade_date && (!g.latest_trade_date || r.trade_date > g.latest_trade_date)) g.latest_trade_date = r.trade_date;
    groups.set(r.member_id, g);
  }
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name));
}
// Same shape as trade_matcher.member_index.activity_summary (24-month window ending this month).
function activity(scope) {
  const now = new Date(), today = now.toISOString().slice(0, 10), months = [];
  for (let i = 23; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    months.push(d.toISOString().slice(0, 7));
  }
  const monthly = Object.fromEntries(months.map((m) => [m, { month: m, ...zero() }]));
  const totals = { trades: scope.length, members: new Set(scope.map((r) => r.member_id).filter(Boolean)).size, ...zero() };
  const tickers = new Map();
  for (const r of scope) {
    totals[kindOf(r)]++;
    if (r.trade_date && monthly[r.trade_date.slice(0, 7)]) monthly[r.trade_date.slice(0, 7)][kindOf(r)]++;
    if (r.ticker) {
      const t = tickers.get(r.ticker) || { ticker: r.ticker, asset: r.asset_text, ...zero(), total: 0 };
      t[kindOf(r)]++;
      t.total++;
      tickers.set(r.ticker, t);
    }
  }
  return {
    totals, window: { from: months[0], to: months.at(-1), today }, monthly: Object.values(monthly),
    top_tickers: [...tickers.values()].sort((a, b) => b.total - a.total || a.ticker.localeCompare(b.ticker)).slice(0, 10),
    recent: scope.filter((r) => r.trade_date && r.trade_date <= today).sort(byDate).slice(0, 25).map((r) => ({ ...r, kind: kindOf(r) })),
    undated: scope.filter((r) => !r.trade_date).length,
    predictions_version: state.predictionsReady ? PREDICTIONS : null, snapshot_version: state.predictionsReady ? SNAPSHOT : null,
  };
}

const server = http.createServer(async (req, res) => {
  const send = (status, body) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };
  try {
    let raw = "";
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 1000000) return send(413, { error: "fixture request too large" });
    }
    const body = raw ? JSON.parse(raw) : {};
    const url = new URL(req.url, "http://fixture");
    const path = url.pathname;
    if (path === "/health") return send(200, { status: "ok", fixture: true });
    if (path === "/__control" && req.method === "POST") {
      state = { ...defaults(), ...body };
      return send(200, state);
    }
    if (path === "/__state") return send(200, state);
    if (state.delayMs) await new Promise((resolve) => setTimeout(resolve, state.delayMs));

    if (path === "/embed" && req.method === "POST") {
      return send(state.embedStatus, state.embedStatus === 200
        ? { vectors: body.texts.map(() => [1, ...Array(383).fill(0)]) } : { error: "fixture embedder unavailable" });
    }

    if (path === "/api/chat" && req.method === "POST") {
      state.generations++;
      if (state.llmStatus !== 200) return send(state.llmStatus, { error: "fixture LLM unavailable" });
      // Like `ollama /api/chat` with stream:true: one JSON object per line, the last with done:true.
      res.writeHead(200, { "Content-Type": "application/x-ndjson" });
      const words = ANSWER.split(/(?<= )/);
      let i = 0;
      const timer = setInterval(() => {
        if (i < words.length) {
          res.write(JSON.stringify({ model: "gemma3:1b", message: { role: "assistant", content: words[i++] }, done: false }) + "\n");
        } else {
          clearInterval(timer);
          res.end(JSON.stringify({ model: "gemma3:1b", message: { role: "assistant", content: "" }, done: true }) + "\n");
        }
      }, state.tokenDelayMs);
      res.on("close", () => clearInterval(timer));
      return;
    }

    // trade-matcher API
    if (path.startsWith("/trades/") || path === "/members" || path.startsWith("/members/") || path === "/activity") {
      if (state.tradeStatus !== 200) return send(state.tradeStatus, { detail: "fixture matcher unavailable" });
      const version = url.searchParams.get("version");
      if (version && version !== SNAPSHOT) return send(409, { detail: "prediction snapshot changed", snapshot_version: SNAPSHOT });
    }
    if (path.startsWith("/trades/")) {
      const ticker = decodeURIComponent(path.split("/")[2] || "").toUpperCase();
      const includeUnsure = url.searchParams.get("include_unsure") !== "false";
      const k = url.searchParams.get("kind");
      const rows = ROWS.filter((r) => r.ticker === ticker && (includeUnsure || !r.unsure) && (!k || kindOf(r) === k)).sort(byDate);
      const { slice, ...rest } = page(url, rows, { ticker, include_unsure: includeUnsure });
      return send(200, { count: rows.length, trades: slice, ...rest });
    }
    if (path === "/members") {
      const q = norm(url.searchParams.get("query") || "") || "";
      const list = members().filter((m) => !q || m.name.toLowerCase().includes(q));
      const sort = url.searchParams.get("sort");
      if (sort === "recent") list.sort((a, b) => (b.latest_trade_date || "").localeCompare(a.latest_trade_date || ""));
      if (sort === "trades") list.sort((a, b) => b.trade_count - a.trade_count);
      const { slice, ...rest } = page(url, list);
      return send(200, { members: slice, ...rest });
    }
    if (path === "/activity") {
      const mid = url.searchParams.get("member_id"), ticker = url.searchParams.get("ticker");
      const scope = mid ? ROWS.filter((r) => r.member_id === mid) : ticker ? ROWS.filter((r) => r.ticker === ticker.toUpperCase()) : ROWS;
      if (mid && !scope.length) return send(404, { detail: "member unavailable in this snapshot" });
      return send(200, activity(scope));
    }
    const member = path.match(/^\/members\/([^/]+)\/trades$/);
    if (member) {
      const id = decodeURIComponent(member[1]);
      const mine = ROWS.filter((r) => r.member_id === id);
      if (!mine.length) return send(404, { detail: "member unavailable in this snapshot" });
      const t = url.searchParams.get("ticker"), k = url.searchParams.get("kind");
      const rows = mine.filter((r) => (!t || r.ticker === t.toUpperCase()) && (!k || kindOf(r) === k)).sort(byDate);
      const { slice, ...rest } = page(url, rows, { member: { id, name: mine[0].member, state_district: mine[0].state_district } });
      return send(200, { trades: slice, ...rest });
    }
    return send(404, { error: "unknown fixture endpoint" });
  } catch {
    return send(400, { error: "invalid fixture request" });
  }
});

server.listen(Number(process.env.PORT || 9001), process.env.HOST || "127.0.0.1");
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.close(() => process.exit(0)));
