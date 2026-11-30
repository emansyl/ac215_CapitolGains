# Shared fixture provenance

`report.json` is a schema-preserving copy of tracked historical evidence
`docs/evidence/report_NVDA.json`, captured during planning on November 29, 2026.
It retains NVIDIA company metrics, historical disclosed names/trades, SEC/House
source links and data_version `139f9cc7e3db`. No private fields or credentials
were present to redact. It is historical report evidence, not a fresh live check.

`predictions.jsonl` and the identical
`src/trade-matcher/tests/fixtures/member_predictions.jsonl` are entirely synthetic
raw prediction inputs. Names start with Synthetic; ZZ districts and example.invalid
links are deliberately fictional. They cover multiple tickers, TSLA outside report
coverage, an unmatched asset, partial sale, null date/type/amount/owner/notification,
OCR/uncertain matching, an exact duplicate occurrence, same name/different or
missing district, and a missing member. They carry no generated IDs: the member
lane must derive IDs and snapshot hashes from these raw inputs without dropping
original fields or duplicate occurrences.

`context.json` follows the shared Context response shape. Its question, facts,
and retrieved passage are synthetic; its version references the historical report
only to exercise attribution. It is not evidence of a live retrieval/model answer.

No production fixture flag or fixture loader is introduced. Future test harnesses
must explicitly label fixture-backed screenshots and responses as demo data.
