-- Synthetic MS4 test data for docker-compose.ci.yml. Never load this into a production database.
-- Same tables and report JSON shape as data-processor writes (see src/data-processor/report_data.py).
CREATE EXTENSION IF NOT EXISTS vector;
CREATE TABLE reports (
    ticker TEXT PRIMARY KEY, company TEXT, report JSONB, facts TEXT, trades TEXT, data_version TEXT
);
CREATE TABLE chunks (
    id SERIAL PRIMARY KEY, doc_type TEXT, ticker TEXT, source TEXT, source_url TEXT, section TEXT,
    chunk_index INT, content TEXT, data_version TEXT, processing_version TEXT, embedding VECTOR(384)
);
CREATE TABLE answers (
    prompt_sha256 TEXT PRIMARY KEY, model TEXT, answer TEXT, created_at TIMESTAMPTZ DEFAULT now()
);

WITH companies(ticker, company) AS (
    VALUES ('AAPL', 'Apple Fixture Inc.'), ('MSFT', 'Microsoft Fixture Corp.'), ('NVDA', 'NVIDIA Fixture Corp.')
), points AS (
    SELECT jsonb_build_object(
        'revenue', '[{"fy":"FY2024","end":"2024-12-31","value":100000000000},{"fy":"FY2025","end":"2025-12-31","value":110000000000}]'::jsonb,
        'net_income', '[{"fy":"FY2024","end":"2024-12-31","value":20000000000},{"fy":"FY2025","end":"2025-12-31","value":23000000000}]'::jsonb,
        'net_margin', '[{"fy":"FY2024","end":"2024-12-31","value":20},{"fy":"FY2025","end":"2025-12-31","value":21}]'::jsonb,
        'operating_cash_flow', '[{"fy":"FY2024","end":"2024-12-31","value":22000000000},{"fy":"FY2025","end":"2025-12-31","value":25000000000}]'::jsonb,
        'eps_diluted', '[{"fy":"FY2024","end":"2024-12-31","value":1},{"fy":"FY2025","end":"2025-12-31","value":1.2}]'::jsonb
    ) AS series
)
INSERT INTO reports
SELECT ticker, company,
    jsonb_build_object(
        'ticker', ticker, 'company', company, 'fiscal_year', 'FY2025', 'series', series,
        'kpis', '[{"key":"revenue","label":"Revenue","fy":"FY2025","value":"$110.0B","series":[100,110],"change":"+10%"},
                  {"key":"net_margin","label":"Net margin","fy":"FY2025","value":"21.0%","series":[20,21],"change":"+1.0 pts"}]'::jsonb,
        'flags', '[]'::jsonb,
        'labels', '{"revenue":"Revenue","net_income":"Net income","net_margin":"Net margin","operating_cash_flow":"Operating cash flow","eps_diluted":"Diluted EPS"}'::jsonb,
        'sources', jsonb_build_object('xbrl', 'https://example.test/' || ticker || '/facts', 'ten_k', 'https://example.test/' || ticker || '/10k'),
        'trades', CASE WHEN ticker = 'NVDA' THEN '[]'::jsonb ELSE
            '[{"trade_date":"2026-01-05","member":"Legacy Fixture Member","type":"Sell","amount":"$1,001 - $15,000","days_to_disclose":10,"source_url":"https://example.test/legacy-ptr"}]'::jsonb END
    ),
    company || ' (' || ticker || '). Revenue: FY2024 $100.0B, FY2025 $110.0B.',
    CASE WHEN ticker = 'NVDA' THEN '' ELSE 'Legacy Fixture Member: sell on 2026-01-05.' END,
    'ms4-fixture-v1'
FROM companies CROSS JOIN points;

INSERT INTO chunks (doc_type, ticker, source, source_url, section, content, data_version, processing_version, embedding)
SELECT '10-K', ticker, 'fixtures/' || ticker || '/10k.htm', 'https://example.test/' || ticker || '/10k',
    'Item 7', company || ': synthetic filing passage. Revenue increased from $100 billion to $110 billion.',
    'ms4-fixture-v1', 'ms4-test', ('[1,' || repeat('0,', 382) || '0]')::vector
FROM reports;
