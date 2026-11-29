// Test-only stand-ins for HTTP dependencies. Never included in the production image.
const http = require("node:http");

const defaults = () => ({ embedStatus: 200, llmStatus: 200, tradeStatus: 200, predictionsReady: true, delayMs: 0, generations: 0 });
let state = defaults();
const trade = (member, txn_type, extra = {}) => ({
  member, txn_type, trade_date: "2026-02-10", notification_date: "2026-02-20", days_to_disclose: 10,
  amount_range: "$1,001 - $15,000", filing_url: "https://example.test/fixture-ptr", unsure: false, method: "explicit", ...extra,
});
const trades = {
  AAPL: [trade("Fixture Buyer", "P")],
  MSFT: [trade("Fixture Member One", "S"), trade("Fixture Member Two", "S (partial)"),
    trade("Fixture Buyer", "P"), trade("Fixture Scanned Member", null, { amount_range: null, ocr: true, unsure: true })],
  NVDA: [],
};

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
    const path = new URL(req.url, "http://fixture").pathname;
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
      return send(state.llmStatus, state.llmStatus === 200
        ? { message: { content: "Synthetic fixture answer: revenue increased from $100B to $110B [F] [1]." } }
        : { error: "fixture LLM unavailable" });
    }
    if (path.startsWith("/trades/")) {
      const ticker = path.split("/").pop().toUpperCase();
      const rows = trades[ticker] || [];
      return send(state.tradeStatus, state.tradeStatus === 200
        ? { ticker, count: rows.length, trades: rows, predictions_version: state.predictionsReady ? "ms4-fixture-v1" : null }
        : { error: "fixture matcher unavailable" });
    }
    return send(404, { error: "unknown fixture endpoint" });
  } catch {
    return send(400, { error: "invalid fixture request" });
  }
});

server.listen(Number(process.env.PORT || 9001), process.env.HOST || "127.0.0.1");
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.close(() => process.exit(0)));
