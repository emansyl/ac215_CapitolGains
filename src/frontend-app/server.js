// Web app: serves the static page in public/ plus endpoints backed by Postgres.
//   GET  /api/report/:ticker  numbers, year-over-year flags and House trades (computed in data-processor, no model)
//   POST /api/search  question -> 5 closest chunks for the companies it names (or the open report)
//   POST /api/ask     question -> 5 closest chunks + the ticker's exact numbers -> Gemma writes a short cited answer
const crypto = require("crypto");
const fs = require("fs");
const express = require("express");
const { Pool } = require("pg");

const EMBEDDER_URL = process.env.EMBEDDER_URL || "http://model-deploy:8000";
const LLM_URL = process.env.LLM_URL || "http://llm:8080";
// MS3 trade-matcher API (src/trade-matcher). Optional: without it the Congress tab shows the MS2 parsed trades.
const TRADE_API_URL = process.env.TRADE_API_URL || "";
const LLM_MODEL = "gemma3:1b";
const MAX_QUERY_CHARS = 500;
const RESULTS = 5;

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const app = express();
app.use(express.json());
app.use(express.static("public"));

// Each request is one log line, printed and appended to logs/frontend-app.log.
fs.mkdirSync("logs", { recursive: true });
function log(message) {
  const line = `${new Date().toISOString()} frontend-app ${message}`;
  console.log(line);
  fs.appendFileSync("logs/frontend-app.log", line + "\n");
}

// On Cloud Run, model-deploy and llm are private services: each call carries a Google identity token for this
// service's service account, fetched from the metadata server. Locally (USE_GCP_AUTH unset) no token is needed.
async function authHeaders(url) {
  if (process.env.USE_GCP_AUTH !== "1") return {};
  const audience = new URL(url).origin;
  const resp = await fetch(
    `http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity?audience=${audience}`,
    { headers: { "Metadata-Flavor": "Google" } }
  );
  return { Authorization: `Bearer ${await resp.text()}` };
}

// Company names people type, so "Who sold Microsoft stock?" searches Microsoft's documents only.
const COMPANY_NAMES = { AAPL: ["apple"], MSFT: ["microsoft"], NVDA: ["nvidia"], AMZN: ["amazon"], JPM: ["jpmorgan", "jp morgan"] };

// The tickers a question is about: every ticker or company name in the question ("Compare Apple and Microsoft"),
// else the report open on the page, else [] (search all companies).
function detectTickers(query, fallback) {
  const named = Object.entries(COMPANY_NAMES)
    .filter(([ticker, names]) => new RegExp(`\\b${ticker}\\b`).test(query) || names.some((n) => new RegExp(`\\b${n}`, "i").test(query)))
    .map(([ticker]) => ticker);
  if (named.length) return named;
  const t = String(fallback || "").toUpperCase();
  return COMPANY_NAMES[t] ? [t] : [];
}

// Trim the question and cap its length so one request can't send a huge prompt downstream.
function cleanQuery(raw) {
  return String(raw || "").trim().slice(0, MAX_QUERY_CHARS);
}

// Search only the named companies' 10-K passages and the House reports that list their tickers.
// Without the filter, an NVIDIA question can match Microsoft's near-identical supply-chain paragraph (docs/RAG_EXAMPLE.md).
// With several companies, each gets its own share of the results, so one company can't take every slot.
async function retrieve(query, tickers) {
  // 1. Turn the question into a vector with the same model used for the documents.
  const embedResp = await fetch(`${EMBEDDER_URL}/embed`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(await authHeaders(EMBEDDER_URL)) },
    body: JSON.stringify({ texts: [query], is_query: true }),
  });
  const [vector] = (await embedResp.json()).vectors;

  // 2. Find the closest chunks by cosine distance (<=> is pgvector's cosine distance operator).
  const search = (ticker, limit) => pool.query(
    `SELECT doc_type, ticker, source, source_url, section, content, data_version, 1 - (embedding <=> $1::vector) AS similarity
     FROM chunks
     WHERE $3::text IS NULL OR ticker = $3 OR (doc_type = 'ptr' AND content LIKE '%(' || $3 || ')%')
     ORDER BY embedding <=> $1::vector LIMIT $2`,
    [JSON.stringify(vector), limit, ticker]
  );
  if (!tickers.length) return (await search(null, RESULTS)).rows;
  const perTicker = Math.ceil(RESULTS / tickers.length);
  const results = await Promise.all(tickers.map((t) => search(t, perTicker)));
  return mergeResults(results.map((r) => r.rows));
}

// Merge per-company results by similarity. A PTR listing two of the tickers can come back twice; keep it once.
function mergeResults(lists) {
  const seen = new Set();
  return lists.flat()
    .sort((a, b) => b.similarity - a.similarity)
    .filter((r) => {
      const key = `${r.source}|${r.content}`;
      return seen.has(key) ? false : seen.add(key);
    });
}

async function report(ticker) {
  const { rows } = await pool.query("SELECT report, facts, trades, data_version FROM reports WHERE ticker = $1", [ticker]);
  return rows[0] || null;
}

// Trades only go into the prompt when the question is about trading: the 1B model does worse with more text.
const TRADE_WORDS = /congress|house|member|representative|\brep\b|trade|traded|trading|sold|sell|bought|buy|purchas/i;

function factsFor(query, row) {
  if (!row) return null;
  return TRADE_WORDS.test(query) ? `${row.facts}\nHouse trades:\n${row.trades}` : row.facts;
}

// One facts block per company in the question, so "compare Apple and Microsoft revenue" gets both sets of numbers.
async function factsForTickers(query, tickers) {
  const blocks = (await Promise.all(tickers.map(report))).map((row) => factsFor(query, row)).filter(Boolean);
  return blocks.length ? blocks.join("\n\n") : null;
}

// The prompt numbers each chunk so the answer can cite it as [1]..[5], the same numbers the page shows.
// Facts (exact numbers computed in Python from XBRL, plus parsed House trades) come first as [F]: the model
// copies numbers from there instead of doing arithmetic, which a 1B model gets wrong.
function buildPrompt(query, chunks, facts) {
  const context = chunks
    .map((c, i) => `[${i + 1}] (${c.doc_type}${c.ticker ? " " + c.ticker : ""}${c.section ? " " + c.section : ""}, ${c.source})\n${c.content}`)
    .join("\n\n");
  return [
    "Answer the question using only the facts and numbered passages below.",
    "Write 2-3 sentences. After each sentence, cite where it came from, like [F] or [2].",
    ...(facts ? ["Use numbers only as written in [F]; do not calculate new ones."] : []),
    'If they do not answer the question, say "The sources don\'t answer this."',
    "",
    ...(facts ? [`[F] ${facts}`, ""] : []),
    context,
    "",
    `Question: ${query}`,
  ].join("\n");
}

// Answers are stored by a hash of the exact prompt + model. Ollama gives a slightly different answer when it
// reuses its cache for a prompt it has seen before (the math runs in a different order), so "temperature 0"
// alone isn't enough: the first answer and the repeat could differ. Storing the first answer makes every repeat
// identical. The prompt contains the chunks, the [F] numbers and the question, so new data means a new key.
function answerKey(prompt) {
  return crypto.createHash("sha256").update(`${LLM_MODEL}\n${prompt}`).digest("hex");
}

async function cachedGenerate(prompt) {
  const key = answerKey(prompt);
  await pool.query("CREATE TABLE IF NOT EXISTS answers (prompt_sha256 TEXT PRIMARY KEY, model TEXT, answer TEXT, created_at TIMESTAMPTZ DEFAULT now())");
  const { rows } = await pool.query("SELECT answer FROM answers WHERE prompt_sha256 = $1", [key]);
  if (rows.length) return { answer: rows[0].answer, cached: true };
  const answer = await generate(prompt);
  await pool.query("INSERT INTO answers (prompt_sha256, model, answer) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [key, LLM_MODEL, answer]);
  return { answer, cached: false };
}

async function generate(prompt) {
  const resp = await fetch(`${LLM_URL}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(await authHeaders(LLM_URL)) },
    body: JSON.stringify({
      model: LLM_MODEL,
      stream: false,
      options: { temperature: 0, seed: 215 }, // no sampling randomness; see cachedGenerate for the rest
      messages: [{ role: "user", content: prompt }],
    }),
  });
  if (!resp.ok) throw new Error(`llm returned ${resp.status}`);
  return (await resp.json()).message.content.replace(/\*\*/g, "").trim(); // the page shows plain text, so drop markdown bold
}

function summarize(rows) {
  return rows.map((r) => `${r.source} (${r.similarity.toFixed(2)})`).join(", ");
}

// Liveness check for Cloud Run uptime checks and the CI system test. No database or model call.
app.get("/health", (req, res) => res.json({ status: "ok" }));

app.get("/api/report/:ticker", async (req, res) => {
  const ticker = String(req.params.ticker).toUpperCase();
  if (!COMPANY_NAMES[ticker]) {
    return res.status(404).json({ error: `${ticker} isn't one of the example stocks yet.`, tickers: Object.keys(COMPANY_NAMES) });
  }
  try {
    const row = await report(ticker);
    if (!row) return res.status(404).json({ error: "No report yet. Has data-processor finished?" });
    log(`report ${ticker} [data ${row.data_version}]`);
    res.json({ ...row.report, data_version: row.data_version });
  } catch (err) {
    log(`report ${ticker} failed: ${err.message}`);
    res.status(500).json({ error: "Report failed, see logs/frontend-app.log." });
  }
});

// Every House trade the trade-matcher model linked to this ticker (all PTRs since 2025, not just the 23 in the
// MS2 pull), including rows that never printed the ticker. Unsure matches are passed through flagged.
app.get("/api/trades/:ticker", async (req, res) => {
  const ticker = String(req.params.ticker).toUpperCase().replace(/[^A-Z.]/g, "").slice(0, 6);
  if (!TRADE_API_URL) return res.status(503).json({ error: "trade-matcher API not configured" });
  try {
    const url = `${TRADE_API_URL}/trades/${ticker}?limit=200`;
    const resp = await fetch(url, { headers: await authHeaders(TRADE_API_URL), signal: AbortSignal.timeout(20000) });
    if (!resp.ok) throw new Error(`trade-matcher ${resp.status}`);
    const body = await resp.json();
    log(`trades ${ticker} -> ${body.count} matched [${body.predictions_version}]`);
    res.json(body);
  } catch (err) {
    log(`trades ${ticker} failed: ${err.message}`);
    res.status(502).json({ error: "trade-matcher unavailable" });
  }
});

app.post("/api/search", async (req, res) => {
  const query = cleanQuery(req.body.query);
  if (!query) return res.status(400).json({ error: "Type a question first." });

  try {
    const tickers = detectTickers(query, req.body.ticker);
    const rows = await retrieve(query, tickers);
    const dataVersion = rows[0]?.data_version;
    log(`search "${query}" [tickers ${tickers.join(",") || "all"}, data ${dataVersion}] -> ${summarize(rows)}`);
    res.json({ query, tickers, data_version: dataVersion, results: rows });
  } catch (err) {
    log(`search "${query}" failed: ${err.message}`);
    res.status(500).json({ error: "Search failed, see logs/frontend-app.log." });
  }
});

app.post("/api/ask", async (req, res) => {
  const query = cleanQuery(req.body.query);
  if (!query) return res.status(400).json({ error: "Type a question first." });

  const tickers = detectTickers(query, req.body.ticker);
  let rows, facts;
  try {
    rows = await retrieve(query, tickers);
    facts = await factsForTickers(query, tickers);
  } catch (err) {
    log(`ask "${query}" search failed: ${err.message}`);
    return res.status(500).json({ error: "Search failed, see logs/frontend-app.log." });
  }
  const dataVersion = rows[0]?.data_version;

  // If the LLM is down, still return the passages so the page shows something useful.
  try {
    const started = Date.now();
    const { answer, cached } = await cachedGenerate(buildPrompt(query, rows, facts));
    log(`ask "${query}" [tickers ${tickers.join(",") || "all"}, data ${dataVersion}] -> ${summarize(rows)} -> ` +
        `${cached ? "stored answer" : "new answer"} in ${Date.now() - started} ms: ${answer}`);
    res.json({ query, tickers, data_version: dataVersion, model: LLM_MODEL, answer, cached, facts: facts || null, results: rows });
  } catch (err) {
    log(`ask "${query}" llm failed: ${err.message}`);
    res.json({ query, tickers, data_version: dataVersion, answer: null, facts: facts || null, error: "The answer model is unavailable; showing passages only.", results: rows });
  }
});

if (require.main === module) {
  const port = process.env.PORT || 3000; // Cloud Run sets PORT
  app.listen(port, () => log(`listening on port ${port}`));
}

module.exports = { app, cleanQuery, buildPrompt, detectTickers, factsFor, mergeResults, answerKey, MAX_QUERY_CHARS };
