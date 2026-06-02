-- Cache-warm seed for the in-app investment projections (/app/retirement
-- and the holdings projection on /app/accounts). Inserts pending placeholder
-- rows for ~200 of the most-held US retirement symbols so a user's projection
-- isn't empty the moment they add a common holding. The fund-metrics drain
-- cron (src/workers/cron/fund-metrics-drain.ts) picks them up at ~120/day, so
-- the full backfill completes within ~2 days.
--
-- Priority = 2 sits above the default backfill (5) but below user-requested
-- (1) so a live user typing a fresh symbol still gets prioritised.
--
-- Apply once per env:
--   npx wrangler d1 execute compound-cache     --remote --file=src/db/seeds/popular-funds.sql
--   npx wrangler d1 execute compound-cache-dev --remote --file=src/db/seeds/popular-funds.sql
--
-- Idempotent: INSERT OR IGNORE — re-running is safe. If a symbol already
-- exists at any status (pending, ok, failed), it's left alone.

INSERT OR IGNORE INTO fund_metrics (symbol, priority, fetch_status) VALUES
  -- Vanguard core index funds + ETFs
  ('VTSAX', 2, 'pending'),  -- Total Stock Market
  ('VFIAX', 2, 'pending'),  -- S&P 500
  ('VTIAX', 2, 'pending'),  -- Total International
  ('VBTLX', 2, 'pending'),  -- Total Bond
  ('VTWAX', 2, 'pending'),  -- Total World
  ('VTSMX', 2, 'pending'),  -- Total Stock Market (Investor)
  ('VFINX', 2, 'pending'),  -- 500 Index (Investor)
  ('VBMFX', 2, 'pending'),  -- Total Bond (Investor)
  ('VTI',   2, 'pending'),
  ('VOO',   2, 'pending'),
  ('VXUS',  2, 'pending'),
  ('BND',   2, 'pending'),
  ('VT',    2, 'pending'),
  ('VYM',   2, 'pending'),
  ('VIG',   2, 'pending'),
  ('VNQ',   2, 'pending'),
  ('VGT',   2, 'pending'),
  ('VUG',   2, 'pending'),
  ('VTV',   2, 'pending'),
  ('VB',    2, 'pending'),
  ('VO',    2, 'pending'),
  ('VEA',   2, 'pending'),
  ('VWO',   2, 'pending'),

  -- Fidelity ZERO + index funds (huge in 401k plans)
  ('FZROX', 2, 'pending'),  -- Total Market ZERO
  ('FXAIX', 2, 'pending'),  -- 500 Index
  ('FSKAX', 2, 'pending'),  -- Total Market
  ('FTIHX', 2, 'pending'),  -- Total International
  ('FXNAX', 2, 'pending'),  -- US Bond
  ('FZILX', 2, 'pending'),  -- Total International ZERO
  ('FNILX', 2, 'pending'),  -- Large Cap ZERO
  ('FZIPX', 2, 'pending'),  -- Extended Market ZERO
  ('FSMAX', 2, 'pending'),  -- Extended Market
  ('FSPSX', 2, 'pending'),  -- International
  ('FSPGX', 2, 'pending'),  -- Large Cap Growth
  ('FSGGX', 2, 'pending'),  -- Global ex-US
  ('FSRNX', 2, 'pending'),  -- Real Estate
  ('FBALX', 2, 'pending'),  -- Balanced
  ('FCNTX', 2, 'pending'),  -- Contrafund
  ('FMAGX', 2, 'pending'),  -- Magellan

  -- Schwab
  ('SWPPX', 2, 'pending'),  -- S&P 500
  ('SWTSX', 2, 'pending'),  -- Total Market
  ('SWISX', 2, 'pending'),  -- International
  ('SWAGX', 2, 'pending'),  -- US Aggregate Bond
  ('SCHB',  2, 'pending'),
  ('SCHX',  2, 'pending'),
  ('SCHD',  2, 'pending'),
  ('SCHF',  2, 'pending'),
  ('SCHE',  2, 'pending'),
  ('SCHG',  2, 'pending'),
  ('SCHV',  2, 'pending'),
  ('SCHZ',  2, 'pending'),

  -- iShares core ETFs
  ('IVV',  2, 'pending'),
  ('IJH',  2, 'pending'),
  ('IJR',  2, 'pending'),
  ('IEFA', 2, 'pending'),
  ('IEMG', 2, 'pending'),
  ('AGG',  2, 'pending'),
  ('ITOT', 2, 'pending'),
  ('IXUS', 2, 'pending'),
  ('IWM',  2, 'pending'),
  ('IWB',  2, 'pending'),
  ('IWD',  2, 'pending'),
  ('IWF',  2, 'pending'),

  -- State Street SPDR
  ('SPY',  2, 'pending'),
  ('SPLG', 2, 'pending'),
  ('DIA',  2, 'pending'),
  ('MDY',  2, 'pending'),
  ('XLK',  2, 'pending'),
  ('XLF',  2, 'pending'),
  ('XLV',  2, 'pending'),
  ('XLE',  2, 'pending'),
  ('XLY',  2, 'pending'),
  ('XLP',  2, 'pending'),
  ('XLI',  2, 'pending'),
  ('XLU',  2, 'pending'),
  ('XLB',  2, 'pending'),
  ('XLRE', 2, 'pending'),

  -- Invesco
  ('QQQ',  2, 'pending'),
  ('QQQM', 2, 'pending'),
  ('RSP',  2, 'pending'),

  -- ARK
  ('ARKK', 2, 'pending'),
  ('ARKG', 2, 'pending'),
  ('ARKW', 2, 'pending'),

  -- TIPS / inflation / commodity / gold
  ('VTIP', 2, 'pending'),
  ('SCHP', 2, 'pending'),
  ('TIP',  2, 'pending'),
  ('GLD',  2, 'pending'),
  ('IAU',  2, 'pending'),
  ('SLV',  2, 'pending'),

  -- T. Rowe Price common 401k options
  ('PRGFX', 2, 'pending'),
  ('PRWCX', 2, 'pending'),
  ('TRBCX', 2, 'pending'),

  -- American Funds (huge in employer plans)
  ('AGTHX', 2, 'pending'),  -- Growth Fund of America
  ('AIVSX', 2, 'pending'),  -- Investment Company of America
  ('AMECX', 2, 'pending'),  -- Income Fund of America
  ('AWSHX', 2, 'pending'),  -- Washington Mutual

  -- Bond ETFs
  ('TLT',  2, 'pending'),
  ('IEF',  2, 'pending'),
  ('SHY',  2, 'pending'),
  ('LQD',  2, 'pending'),
  ('HYG',  2, 'pending'),
  ('MUB',  2, 'pending'),
  ('BNDX', 2, 'pending'),

  -- International / EM popular ETFs
  ('EFA',  2, 'pending'),
  ('EEM',  2, 'pending'),
  ('VEU',  2, 'pending'),

  -- Sector / thematic
  ('VHT',  2, 'pending'),
  ('VOX',  2, 'pending'),
  ('VPU',  2, 'pending'),
  ('VFH',  2, 'pending'),
  ('VAW',  2, 'pending'),

  -- Mega-cap individual stocks (commonly held in retirement accounts)
  ('AAPL', 2, 'pending'),
  ('MSFT', 2, 'pending'),
  ('GOOGL',2, 'pending'),
  ('GOOG', 2, 'pending'),
  ('AMZN', 2, 'pending'),
  ('NVDA', 2, 'pending'),
  ('META', 2, 'pending'),
  ('BRK.B',2, 'pending'),
  ('JPM',  2, 'pending'),
  ('JNJ',  2, 'pending'),
  ('V',    2, 'pending'),
  ('MA',   2, 'pending'),
  ('PG',   2, 'pending'),
  ('HD',   2, 'pending'),
  ('XOM',  2, 'pending'),
  ('CVX',  2, 'pending'),
  ('UNH',  2, 'pending'),
  ('KO',   2, 'pending'),
  ('PEP',  2, 'pending'),
  ('WMT',  2, 'pending'),
  ('COST', 2, 'pending'),
  ('LLY',  2, 'pending'),
  ('AVGO', 2, 'pending'),
  ('TSLA', 2, 'pending'),
  ('BAC',  2, 'pending'),
  ('WFC',  2, 'pending'),
  ('DIS',  2, 'pending'),
  ('NFLX', 2, 'pending'),
  ('MCD',  2, 'pending'),
  ('NKE',  2, 'pending'),
  ('ABBV', 2, 'pending'),
  ('TMO',  2, 'pending'),
  ('ABT',  2, 'pending'),
  ('CRM',  2, 'pending'),
  ('ADBE', 2, 'pending'),
  ('CSCO', 2, 'pending'),
  ('ORCL', 2, 'pending'),
  ('INTC', 2, 'pending'),
  ('AMD',  2, 'pending'),
  ('IBM',  2, 'pending'),

  -- Target-date funds (Vanguard) — extremely common 401k default
  ('VFFVX', 2, 'pending'),  -- 2055
  ('VTTSX', 2, 'pending'),  -- 2060
  ('VFIFX', 2, 'pending'),  -- 2050
  ('VFORX', 2, 'pending'),  -- 2040
  ('VTHRX', 2, 'pending'),  -- 2030
  ('VTWNX', 2, 'pending'),  -- 2020
  ('VTINX', 2, 'pending'),  -- Target Retirement Income

  -- Fidelity Freedom Index (target-date)
  ('FIPFX', 2, 'pending'),  -- 2055
  ('FDEWX', 2, 'pending'),  -- 2060
  ('FIPDX', 2, 'pending'),  -- 2050
  ('FBIFX', 2, 'pending'),  -- 2040
  ('FXIFX', 2, 'pending'),  -- 2030

  -- Crypto-ish (spot Bitcoin / Ethereum ETFs)
  ('IBIT', 2, 'pending'),
  ('FBTC', 2, 'pending'),
  ('GBTC', 2, 'pending'),
  ('ETHE', 2, 'pending'),
  ('BITO', 2, 'pending');
