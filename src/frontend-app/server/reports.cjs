// Report helpers and transitional legacy handlers. No resources are created at import.
const crypto = require('node:crypto');
const {requestJson} = require('./upstream.cjs');
const {SYSTEM_RULES, neutralizeInstructions} = require('./guardrails.cjs');
const {DEFAULT_MODEL} = require('./runtime.cjs');
const MAX_QUERY_CHARS = 500;
const RESULTS = 5;
function buildPrompt(query, chunks, facts) {
  const context = chunks
    .map((c, i) => `[${i + 1}] (${c.doc_type}${c.ticker ? " " + c.ticker : ""}${c.section ? " " + c.section : ""}, ${c.source})\n${neutralizeInstructions(c.content)}`)
    .join("\n\n");
  // Rules first; retrieved text and the question are quoted data with override attempts neutralized.
  return [
    ...SYSTEM_RULES,
    "Answer the question using only the facts and numbered passages below.",
    "Write 2-3 sentences. After each sentence, cite where it came from, like [F] or [2].",
    ...(facts ? ["Use numbers only as written in [F]; do not calculate new ones."] : []),
    ...(facts && /House trades in /.test(facts)
      ? ["The trade numbers are already shown to the user above your answer. Don't repeat them; add what the passages say."]
      : []),
    'If they do not answer the question, say "The sources don\'t answer this."',
    "",
    ...(facts ? [`[F] ${facts}`, ""] : []),
    context,
    "",
    `Question: ${neutralizeInstructions(query)}`,
  ].join("\n");
}

function answerKey(prompt, model = DEFAULT_MODEL) {
  return crypto.createHash("sha256").update(`${model}\n${prompt}`).digest("hex");
}


function createReportService(runtime) {
 const {pool, fetchImpl: fetch, authHeaders} = runtime;
 const {embedderUrl: EMBEDDER_URL, tradeApiUrl: TRADE_API_URL} = runtime.config;
 // Messages would contain user questions and upstream errors; log only a safe event.
 const log = () => runtime.logger('report_operation');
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
async function retrieve(query, tickers, {signal} = {}) {
  // 1. Turn the question into a vector with the same model used for the documents.
  // Bounded: auth + headers + body share a 20s deadline and the caller's signal; bad shapes are upstream errors.
  const body = await requestJson(`${EMBEDDER_URL}/embed`, {
    fetchImpl: fetch, authHeaders, signal, timeoutMs: 20000, method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ texts: [query], is_query: true }),
  });
  const vector = Array.isArray(body.vectors) ? body.vectors[0] : null;
  if (!Array.isArray(vector) || !vector.length || !vector.every(Number.isFinite)) throw new Error("Invalid embedding response");
  signal?.throwIfAborted();

  // 2. Find the closest chunks by cosine distance (<=> is pgvector's cosine distance operator).
  // Pool-level query_timeout bounds the client wait and statement_timeout the server; neither is an HTTP cancel.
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

async function report(ticker, {signal} = {}) {
  signal?.throwIfAborted();
  const { rows } = await pool.query("SELECT report, facts, trades, data_version FROM reports WHERE ticker = $1", [ticker]);
  signal?.throwIfAborted();
  return rows[0] || null;
}

// Trades only go into the prompt when the question is about trading: the 1B model does worse with more text.
const TRADE_WORDS = /congress|house|member|representative|\brep\b|trade|traded|trading|sold|sell|bought|buy|purchas/i;

function factsFor(query, row) {
  if (!row) return null;
  return TRADE_WORDS.test(query) ? `${row.facts}\nHouse trades:\n${row.trades}` : row.facts;
}

// --- Trade questions: stats from the MS3 trade-matcher ---------------------------------------------------------
// The 1B model drops trades and mixes up dates when it reads a list of them, and it ignores numbers in [F] for trade
// questions (docs/RAG_EXAMPLE.md, Example 1). So for a trade question, code computes the stats over every trade the
// trade-matcher matched to the ticker and writes the summary sentence itself; the model's answer goes under it.

const TXN_KIND = { P: "buy", S: "sell", "S (partial)": "sell", E: "exchange" };
const SELL_WORDS = /\b(sold|sell|sells|selling|sale|sales)\b/i;
const BUY_WORDS = /\b(bought|buy|buys|buying|purchas\w*)\b/i;

// "Who sold X?" -> "sell", "Who bought X?" -> "buy", anything else (or both) -> null = all trades.
function tradeKind(query) {
  const sell = SELL_WORDS.test(query), buy = BUY_WORDS.test(query);
  return sell === buy ? null : sell ? "sell" : "buy";
}

// "$15,001 - $50,000" -> { low: 15001, high: 50000 }; "Over $50,000,000" -> { low: 50000001, high: null }.
// PTRs report brackets, not exact amounts. Missing (OCR rows: tick boxes not read) or unreadable -> null.
function parseAmount(range) {
  const nums = String(range || "").match(/\$?[\d,]+/g)?.map((s) => Number(s.replace(/[$,]/g, ""))).filter((n) => n > 0) || [];
  if (nums.length >= 2) return { low: nums[0], high: nums[1] };
  if (nums.length === 1 && /over|\+|above/i.test(range)) return { low: nums[0] + 1, high: null };
  return null;
}

// $1,215,000 -> "$1.2M", $250,021 -> "$250K", $1,001 -> "$1K"
function money(n) {
  if (n >= 1e9) return `$${+(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `$${+(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${Math.round(n / 1e3)}K`;
  return `$${n}`;
}

// "2023-03-15" -> "Mar 2023"
function monthYear(iso) {
  const [y, m] = String(iso).split("-").map(Number);
  return m ? `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1]} ${y}` : String(iso);
}

// [{member}] -> [{ name, n }], most trades first, ties by name.
function byMember(trades) {
  const counts = {};
  for (const t of trades) if (t.member) counts[t.member] = (counts[t.member] || 0) + 1;
  return Object.entries(counts).map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
}

// Everything the summary needs, computed in plain code from the trade-matcher's rows.
function tradeStats(trades) {
  const count = { buy: 0, sell: 0, exchange: 0, unknown: 0 };
  let low = 0, high = 0, openEnded = false, withAmount = 0;
  let largest = null; // { size, amount, trades }: the biggest bracket, with every trade in it
  const dates = [];

  for (const t of trades) {
    count[TXN_KIND[t.txn_type] || "unknown"] += 1;
    if (t.trade_date) dates.push(t.trade_date);
    const amt = parseAmount(t.amount_range);
    if (!amt) continue;
    withAmount += 1;
    low += amt.low;
    if (amt.high === null) openEnded = true; else high += amt.high;
    const size = amt.high ?? Infinity;
    if (!largest || size > largest.size) largest = { size, amount: t.amount_range, trades: [t] };
    else if (size === largest.size) largest.trades.push(t);
  }
  dates.sort();
  return {
    n: trades.length,
    ...count,
    first: dates[0] || null,
    last: dates[dates.length - 1] || null,
    withAmount,
    total: withAmount ? { low, high: openEnded ? null : high } : null,
    largest: largest && { amount: largest.amount, n: largest.trades.length, members: byMember(largest.trades) },
    topMembers: byMember(trades),
    unsure: trades.filter((t) => t.unsure).length,
    ocr: trades.filter((t) => t.ocr).length,
  };
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const NOUN = { sell: "sale", buy: "purchase" };
const ROLE = { sell: "sellers", buy: "buyers" };
const totalText = (t) => (t.high === null ? `over ${money(t.low)}` : `${money(t.low)} to ${money(t.high)}`);
const members = (list, max = 3) =>
  list.slice(0, max).map((m) => `${m.name} (${m.n})`).join(", ") + (list.length > max ? `, and ${list.length - max} more` : "");

// The answer's first lines, written by code from the stats. kind: "sell" | "buy" | null (all trades).
// unknown: trades with no buy/sell on the form (scanned PTRs), left out when kind is set.
// scope: {returned, count} from the trade-matcher. When returned < count the stats describe a capped subset only.
function tradeSummary(ticker, s, kind = null, unknown = 0, scope = null) {
  const noun = NOUN[kind] || "trade";
  const capped = scope && Number.isFinite(scope.count) && scope.returned < scope.count;
  const cover = capped ? `Summary covers the newest ${scope.returned} returned records out of ${scope.count} matched records; ` +
    "counts, totals, members and dates outside that subset are not included." : "";
  if (!s.n) return capped
    ? `No House ${noun}s of ${ticker} in the newest ${scope.returned} returned records out of ${scope.count} matched records; this does not show there are none. ${cover}`
    : `No House ${noun}s of ${ticker} found in the trade reports we have.`;
  const split = kind ? "" : ` (${[plural(s.buy, "buy"), plural(s.sell, "sell"), ...(s.exchange ? [plural(s.exchange, "exchange")] : []), ...(s.unknown ? [`${s.unknown} unknown`] : [])].join(", ")})`;
  const [from, to] = [monthYear(s.first), monthYear(s.last)];
  const range = s.first === s.last ? `on ${s.first}` : from === to ? `in ${from}` : `between ${from} and ${to}`;
  const lines = [
    `House members reported ${plural(s.n, noun)} of ${ticker} ${range}${split}` +
      `${s.total ? `, totaling ${totalText(s.total)}` : ""}.`,
  ];
  if (s.largest) {
    lines.push(s.largest.n === 1
      ? `The largest was ${s.largest.amount}, by ${s.largest.members[0].name}.`
      : `The largest were ${plural(s.largest.n, noun)} of ${s.largest.amount}, by ${members(s.largest.members)}.`);
  }
  if (s.topMembers.length) lines.push(`Most active ${ROLE[kind] || "traders"}: ${members(s.topMembers)}.`);
  const notes = [];
  if (s.total && s.withAmount < s.n) notes.push(`${plural(s.n - s.withAmount, noun)} without an amount`);
  if (unknown) notes.push(`${plural(unknown, "trade")} from scanned forms that don't show buy or sell`);
  if (notes.length) lines.push(`Amounts are reported as ranges. Not counted: ${notes.join("; ")}.`);
  else if (s.total) lines.push("Amounts are reported as ranges.");
  if (cover) lines.unshift(cover);
  return lines.join(" ");
}

// Matched trades for one ticker from the trade-matcher API, or null if it isn't configured or doesn't answer
// (the caller then falls back to the MS2 trade list, like the Congress tab does).
async function fetchMatchedTrades(ticker, baseUrl = TRADE_API_URL, {signal} = {}) {
  if (!baseUrl) return null;
  try {
    const resp = await fetch(`${baseUrl}/trades/${ticker}?limit=500`, {
      headers: await authHeaders(baseUrl), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000),
    });
    if (!resp.ok) throw new Error(`trade-matcher ${resp.status}`);
    const body = await resp.json();
    // No predictions loaded (local compose without TRADE_PREDICTIONS_URI, or a cold start still loading): every
    // ticker would read as "0 trades", which is wrong, so treat it as unavailable.
    if (!body.predictions_version) throw new Error("trade-matcher has no predictions loaded");
    return body;
  } catch (err) {
    // Caller cancellation/deadline is not an optional-data failure: propagate instead of falling back.
    if (signal?.aborted) throw signal.reason;
    log(`ask trades ${ticker} failed, using MS2 trades: ${err.message}`);
    return null;
  }
}

// One company: { facts, summary }. Trade questions get the trade-matcher stats (summary written by code, and the
// same sentence in [F] so the model doesn't contradict it); otherwise, or if the API is down, the MS2 facts.
function factsWithTrades(query, row, ticker, matched) {
  if (!TRADE_WORDS.test(query) || !matched) return { facts: factsFor(query, row), summary: null };
  const kind = tradeKind(query);
  const all = matched.trades || [];
  const picked = kind ? all.filter((t) => TXN_KIND[t.txn_type] === kind) : all;
  const unknown = kind ? all.filter((t) => !TXN_KIND[t.txn_type]).length : 0;
  const scope = { returned: all.length, count: Number.isFinite(matched.count) ? matched.count : all.length };
  const summary = tradeSummary(ticker, tradeStats(picked), kind, unknown, scope);
  // fetchMatchedTrades only returns a body with predictions_version, so a loaded snapshot is already guaranteed here.
  const whole = scope.returned >= scope.count;
  const block = `House trades in ${ticker} (${whole ? "all matched trade reports" : `newest ${scope.returned} of ${scope.count} matched trade reports`}):\n${summary}`;
  return { facts: row ? `${row.facts}\n${block}` : block, summary };
}

// One facts block per company in the question, so "compare Apple and Microsoft revenue" gets both sets of numbers.
async function factsForTickers(query, tickers, {signal} = {}) {
  signal?.throwIfAborted();
  const wantsTrades = TRADE_WORDS.test(query);
  const parts = await Promise.all(tickers.map(async (t) => {
    const [row, matched] = await Promise.all([report(t, {signal}), wantsTrades ? fetchMatchedTrades(t, TRADE_API_URL, {signal}) : null]);
    return factsWithTrades(query, row, t, matched);
  }));
  const join = (key) => parts.map((p) => p[key]).filter(Boolean).join(key === "facts" ? "\n\n" : "\n") || null;
  return { facts: join("facts"), summary: join("summary") };
}

// Typed errors, same shape as every other route: {error, code, retryable}.
const fail = (res, status, error, code, retryable, extra = {}) => res.status(status).json({ error, code, retryable, ...extra });
const TICKER_SHAPE = /^[A-Za-z][A-Za-z0-9.-]{0,9}$/;

async function getReport(req, res) {
  const raw = String(req.params.ticker);
  if (!TICKER_SHAPE.test(raw)) return fail(res, 400, "Not a valid ticker symbol.", "invalid_ticker", false);
  const ticker = raw.toUpperCase();
  if (!COMPANY_NAMES[ticker]) {
    return fail(res, 404, `${ticker} isn't one of the example stocks yet.`, "not_found", false, { tickers: Object.keys(COMPANY_NAMES) });
  }
  try {
    const row = await report(ticker);
    if (!row) return fail(res, 404, "No report yet. Has data-processor finished?", "not_found", false);
    log();
    res.json({ ...row.report, data_version: row.data_version });
  } catch {
    log();
    fail(res, 503, "The report database is unavailable. Try again.", "unavailable", true);
  }
}

async function search(req, res) {
  const query = cleanQuery(req.body?.query);
  if (!query) return fail(res, 400, "Type a question first.", "invalid_input", false);
  try {
    const tickers = detectTickers(query, req.body?.ticker);
    const rows = await retrieve(query, tickers);
    log();
    res.json({ query, tickers, data_version: rows[0]?.data_version, results: rows });
  } catch {
    log();
    fail(res, 503, "Search is unavailable. Try again.", "unavailable", true);
  }
}

 return {report, retrieve, getReport, search, cleanQuery, buildPrompt, detectTickers, factsFor, mergeResults, answerKey, MAX_QUERY_CHARS, parseAmount, money, tradeKind, tradeStats, tradeSummary, fetchMatchedTrades, factsWithTrades, factsForTickers};
}
module.exports = {createReportService, buildPrompt, answerKey};
