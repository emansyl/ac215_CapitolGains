// Minimal web app: serves the static page in public/ and one search endpoint backed by pgvector.
const fs = require("fs");
const express = require("express");
const { Pool } = require("pg");

const EMBEDDER_URL = process.env.EMBEDDER_URL || "http://embedder:8000";
const MAX_QUERY_CHARS = 500;
const RESULTS = 5;

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const app = express();
app.use(express.json());
app.use(express.static("public"));

// Each search is one log line, printed and appended to logs/web.log.
fs.mkdirSync("logs", { recursive: true });
function log(message) {
  const line = `${new Date().toISOString()} web ${message}`;
  console.log(line);
  fs.appendFileSync("logs/web.log", line + "\n");
}

app.post("/api/search", async (req, res) => {
  const query = String(req.body.query || "").trim().slice(0, MAX_QUERY_CHARS);
  if (!query) return res.status(400).json({ error: "Type a question first." });

  try {
    // 1. Turn the question into a vector with the same model used for the documents.
    const embedResp = await fetch(`${EMBEDDER_URL}/embed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ texts: [query], is_query: true }),
    });
    const [vector] = (await embedResp.json()).vectors;

    // 2. Find the closest chunks by cosine distance (<=> is pgvector's cosine distance operator).
    const { rows } = await pool.query(
      `SELECT doc_type, ticker, source, content, 1 - (embedding <=> $1::vector) AS similarity
       FROM chunks ORDER BY embedding <=> $1::vector LIMIT $2`,
      [JSON.stringify(vector), RESULTS]
    );
    log(`search "${query}" -> ${rows.map((r) => `${r.source} (${r.similarity.toFixed(2)})`).join(", ")}`);
    res.json({ results: rows });
  } catch (err) {
    log(`search "${query}" failed: ${err.message}`);
    res.status(500).json({ error: "Search failed, see logs/web.log." });
  }
});

app.listen(3000, () => log("listening on http://localhost:3000"));
