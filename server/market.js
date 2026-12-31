export const DEFAULT_WATCHLIST = ['NVDA', 'AAPL', 'MSFT', 'TSLA', 'AMZN', 'META', 'AMD', 'GOOGL', 'NFLX', 'JPM'];

export const MAX_SYMBOLS = 20;

// Market indexes used only for the daily market trend strip. They are always fed
// with bars, are never shown as watchlist rows and never raise alerts.
export const MARKET_INDEXES = [
  { symbol: 'SPY', label: 'S&P 500' },
  { symbol: 'QQQ', label: 'Nasdaq 100' },
  { symbol: 'DIA', label: 'Dow Jones' },
];

export function withMarketSymbols(watchlist) {
  const out = [...watchlist];
  for (const { symbol } of MARKET_INDEXES) {
    if (!out.includes(symbol)) out.push(symbol);
  }
  return out;
}
export const MAX_ALERTS = 60;
export const MAX_BARS = 170;
export const CHART_BARS = 46;

export const SYMBOL_INFO = {
  AAPL: { name: 'Apple', base: 278.4 },
  MSFT: { name: 'Microsoft', base: 486.2 },
  NVDA: { name: 'NVIDIA', base: 187.6 },
  AMZN: { name: 'Amazon', base: 231.8 },
  GOOGL: { name: 'Alphabet', base: 196.3 },
  META: { name: 'Meta Platforms', base: 648.5 },
  TSLA: { name: 'Tesla', base: 421.7 },
  AMD: { name: 'Advanced Micro Devices', base: 162.9 },
  NFLX: { name: 'Netflix', base: 1084.0 },
  JPM: { name: 'JPMorgan Chase', base: 302.4 },
  AVGO: { name: 'Broadcom', base: 361.2 },
  COST: { name: 'Costco', base: 912.5 },
  ORCL: { name: 'Oracle', base: 214.6 },
  CRM: { name: 'Salesforce', base: 268.9 },
  PLTR: { name: 'Palantir', base: 176.4 },
  COIN: { name: 'Coinbase', base: 294.1 },
  UBER: { name: 'Uber', base: 88.7 },
  SPY: { name: 'SPDR S&P 500 ETF', base: 684.2 },
  QQQ: { name: 'Invesco QQQ Trust', base: 612.8 },
  DIA: { name: 'SPDR Dow Jones ETF', base: 446.3 },
  DIS: { name: 'Walt Disney', base: 114.3 },
  BAC: { name: 'Bank of America', base: 52.6 },
  V: { name: 'Visa', base: 346.8 },
  WMT: { name: 'Walmart', base: 108.4 },
  XOM: { name: 'Exxon Mobil', base: 118.9 },
};

export const SYMBOL_PATTERN = /^[A-Z][A-Z0-9.-]{0,9}$/;

export function normalizeSymbol(value) {
  if (typeof value !== 'string') return null;
  const symbol = value.trim().toUpperCase();
  return SYMBOL_PATTERN.test(symbol) ? symbol : null;
}

export function symbolName(symbol) {
  return SYMBOL_INFO[symbol]?.name || symbol;
}

export function attachNames(stocks) {
  return stocks;
}
