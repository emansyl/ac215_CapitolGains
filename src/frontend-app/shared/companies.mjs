// The companies with 10-K reports and Ask sources, and the one rule for finding them in a question.
// Shared by the Express server (CommonJS `require` of this ES module, supported since Node 22.12) and the React
// client (Vite import), so the list and the matching can never drift apart.
export const COMPANIES = Object.freeze([
  {ticker: 'AAPL', names: ['apple']},
  {ticker: 'MSFT', names: ['microsoft']},
  {ticker: 'NVDA', names: ['nvidia']},
  {ticker: 'AMZN', names: ['amazon']},
  {ticker: 'JPM', names: ['jpmorgan', 'jp morgan']},
].map(c => Object.freeze({...c, names: Object.freeze(c.names)})));

export const TICKERS = Object.freeze(COMPANIES.map(c => c.ticker));
// Alphabetical, for pickers.
export const TICKERS_SORTED = Object.freeze([...TICKERS].sort());

export function isSupportedTicker(value) {
  return typeof value === 'string' && TICKERS.includes(value.toUpperCase());
}

// Every supported company a question names, by ticker or company name, as whole words in any case
// ("msft", "Apple's", "JP Morgan"), in COMPANIES order. "Appleton" or "Amazonian" name nothing.
const PATTERNS = COMPANIES.map(c => [c.ticker, new RegExp(`\\b(?:${[c.ticker, ...c.names].map(n => n.replace(/ /g, '\\s+')).join('|')})\\b`, 'i')]);
export function tickersNamedIn(query) {
  const text = String(query ?? '');
  return PATTERNS.filter(([, pattern]) => pattern.test(text)).map(([ticker]) => ticker);
}
