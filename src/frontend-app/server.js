// Web app: serves the static page in public/ plus two endpoints backed by pgvector.
//   POST /api/search  question -> 5 closest chunks
//   POST /api/ask     question -> 5 closest chunks -> Gemma writes a short answer citing them as [1]-[5]
const fs = require("fs");
const express = require("express");
const { Pool } = require("pg");

const EMBEDDER_URL = process.env.EMBEDDER_URL || "http://model-deploy:8000";
const LLM_URL = process.env.LLM_URL || "http://llm:8080";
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

// Trim the question and cap its length so one request can't send a huge prompt downstream.
function cleanQuery(raw) {
  return String(raw || "").trim().slice(0, MAX_QUERY_CHARS);
}

async function retrieve(query) {
  // 1. Turn the question into a vector with the same model used for the documents.
  const embedResp = await fetch(`${EMBEDDER_URL}/embed`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(await authHeaders(EMBEDDER_URL)) },
    body: JSON.stringify({ texts: [query], is_query: true }),
  });
  const [vector] = (await embedResp.json()).vectors;

  // 2. Find the closest chunks by cosine distance (<=> is pgvector's cosine distance operator).
  const { rows } = await pool.query(
    `SELECT doc_type, ticker, source, source_url, content, data_version, 1 - (embedding <=> $1::vector) AS similarity
     FROM chunks ORDER BY embedding <=> $1::vector LIMIT $2`,
    [JSON.stringify(vector), RESULTS]
  );
  return rows;
}

// The prompt numbers each chunk so the answer can cite it as [1]..[5], the same numbers the page shows.
function buildPrompt(query, chunks) {
  const context = chunks
    .map((c, i) => `[${i + 1}] (${c.doc_type}${c.ticker ? " " + c.ticker : ""}, ${c.source})\n${c.content}`)
    .join("\n\n");
  return [
    "Answer the question using only the numbered passages below.",
    "Write 2-3 sentences. After each sentence, cite the passage it came from, like [2].",
    'If the passages do not answer the question, say "The sources don\'t answer this."',
    "",
    context,
    "",
    `Question: ${query}`,
  ].join("\n");
}

async function generate(prompt) {
  const resp = await fetch(`${LLM_URL}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(await authHeaders(LLM_URL)) },
    body: JSON.stringify({
      model: LLM_MODEL,
      stream: false,
      options: { temperature: 0 }, // same question + same chunks -> same answer
      messages: [{ role: "user", content: prompt }],
    }),
  });
  if (!resp.ok) throw new Error(`llm returned ${resp.status}`);
  return (await resp.json()).message.content.replace(/\*\*/g, "").trim(); // the page shows plain text, so drop markdown bold
}

function summarize(rows) {
  return rows.map((r) => `${r.source} (${r.similarity.toFixed(2)})`).join(", ");
}

app.post("/api/search", async (req, res) => {
  const query = cleanQuery(req.body.query);
  if (!query) return res.status(400).json({ error: "Type a question first." });

  try {
    const rows = await retrieve(query);
    const dataVersion = rows[0]?.data_version;
    log(`search "${query}" [data ${dataVersion}] -> ${summarize(rows)}`);
    res.json({ query, data_version: dataVersion, results: rows });
  } catch (err) {
    log(`search "${query}" failed: ${err.message}`);
    res.status(500).json({ error: "Search failed, see logs/frontend-app.log." });
  }
});

app.post("/api/ask", async (req, res) => {
  const query = cleanQuery(req.body.query);
  if (!query) return res.status(400).json({ error: "Type a question first." });

  let rows;
  try {
    rows = await retrieve(query);
  } catch (err) {
    log(`ask "${query}" search failed: ${err.message}`);
    return res.status(500).json({ error: "Search failed, see logs/frontend-app.log." });
  }
  const dataVersion = rows[0]?.data_version;

  // If the LLM is down, still return the passages so the page shows something useful.
  try {
    const started = Date.now();
    const answer = await generate(buildPrompt(query, rows));
    log(`ask "${query}" [data ${dataVersion}] -> ${summarize(rows)} -> answer in ${Date.now() - started} ms: ${answer}`);
    res.json({ query, data_version: dataVersion, model: LLM_MODEL, answer, results: rows });
  } catch (err) {
    log(`ask "${query}" llm failed: ${err.message}`);
    res.json({ query, data_version: dataVersion, answer: null, error: "The answer model is unavailable; showing passages only.", results: rows });
  }
});

if (require.main === module) {
  const port = process.env.PORT || 3000; // Cloud Run sets PORT
  app.listen(port, () => log(`listening on port ${port}`));
}

module.exports = { app, cleanQuery, buildPrompt, MAX_QUERY_CHARS };
