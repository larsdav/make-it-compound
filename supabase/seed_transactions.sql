-- =============================================================================
-- seed_transactions.sql — Test data for Make It Compound portal
-- =============================================================================
-- Run this in the Supabase SQL Editor (Dashboard → SQL Editor → New query).
-- It finds your admin user automatically and inserts:
--   • 2 accounts (checking + credit card)
--   • 14 categories (expenses + 1 income)
--   • ~60 transactions across March, April, and May 2026
-- Safe to re-run — uses INSERT … ON CONFLICT DO NOTHING throughout.
-- =============================================================================

do $$
declare
  v_user_id   uuid;
  v_checking  uuid;
  v_cc        uuid;

  -- category ids
  c_income    uuid;
  c_groceries uuid;
  c_rent      uuid;
  c_utilities uuid;
  c_internet  uuid;
  c_gas       uuid;
  c_restaurants uuid;
  c_coffee    uuid;
  c_streaming uuid;
  c_shopping  uuid;
  c_gym       uuid;
  c_pharmacy  uuid;
  c_amazon    uuid;
  c_savings   uuid;
begin

  -- ── 1. Find the admin user ─────────────────────────────────────────────────
  select id into v_user_id from public.profiles where role = 'admin' limit 1;
  if v_user_id is null then
    raise exception 'No admin profile found. Create one first (set role=admin in the profiles table).';
  end if;

  -- ── 2. Accounts ───────────────────────────────────────────────────────────
  insert into public.accounts
    (id, user_id, name, mask, type, subtype, institution_name, current_balance_cents, is_manual)
  values
    (gen_random_uuid(), v_user_id, 'Everyday Checking', '4321', 'depository', 'checking', 'Chase', 384200, true),
    (gen_random_uuid(), v_user_id, 'Rewards Visa', '8877', 'credit', 'credit card', 'Chase', 0, true)
  on conflict do nothing;

  -- grab the account ids we just created (or that already exist)
  select id into v_checking from public.accounts
    where user_id = v_user_id and subtype = 'checking' limit 1;
  select id into v_cc from public.accounts
    where user_id = v_user_id and subtype = 'credit card' limit 1;

  if v_checking is null or v_cc is null then
    raise exception 'Could not resolve account IDs. Check that accounts exist for this user.';
  end if;

  -- ── 3. Categories ─────────────────────────────────────────────────────────
  -- Income
  insert into public.categories (id, user_id, name, icon, color, is_income, sort_order)
  values (gen_random_uuid(), v_user_id, 'Paycheck', '💰', '#10b981', true, 0)
  on conflict do nothing;
  select id into c_income from public.categories
    where user_id = v_user_id and name = 'Paycheck' limit 1;

  -- Expenses
  insert into public.categories (id, user_id, name, icon, color, is_income, sort_order)
  values
    (gen_random_uuid(), v_user_id, 'Rent / Mortgage', '🏠', '#6366f1', false, 10),
    (gen_random_uuid(), v_user_id, 'Groceries',        '🛒', '#f59e0b', false, 20),
    (gen_random_uuid(), v_user_id, 'Utilities',        '💡', '#8b5cf6', false, 30),
    (gen_random_uuid(), v_user_id, 'Internet / Phone', '📡', '#3b82f6', false, 40),
    (gen_random_uuid(), v_user_id, 'Gas',              '⛽', '#ef4444', false, 50),
    (gen_random_uuid(), v_user_id, 'Restaurants',      '🍽️', '#f97316', false, 60),
    (gen_random_uuid(), v_user_id, 'Coffee',           '☕', '#a16207', false, 70),
    (gen_random_uuid(), v_user_id, 'Streaming',        '📺', '#7c3aed', false, 80),
    (gen_random_uuid(), v_user_id, 'Shopping',         '🛍️', '#ec4899', false, 90),
    (gen_random_uuid(), v_user_id, 'Gym',              '🏋️', '#14b8a6', false, 100),
    (gen_random_uuid(), v_user_id, 'Pharmacy',         '💊', '#06b6d4', false, 110),
    (gen_random_uuid(), v_user_id, 'Amazon',           '📦', '#d97706', false, 120),
    (gen_random_uuid(), v_user_id, 'Savings Transfer', '🏦', '#059669', false, 130)
  on conflict do nothing;

  select id into c_rent      from public.categories where user_id = v_user_id and name = 'Rent / Mortgage' limit 1;
  select id into c_groceries from public.categories where user_id = v_user_id and name = 'Groceries' limit 1;
  select id into c_utilities from public.categories where user_id = v_user_id and name = 'Utilities' limit 1;
  select id into c_internet  from public.categories where user_id = v_user_id and name = 'Internet / Phone' limit 1;
  select id into c_gas       from public.categories where user_id = v_user_id and name = 'Gas' limit 1;
  select id into c_restaurants from public.categories where user_id = v_user_id and name = 'Restaurants' limit 1;
  select id into c_coffee    from public.categories where user_id = v_user_id and name = 'Coffee' limit 1;
  select id into c_streaming from public.categories where user_id = v_user_id and name = 'Streaming' limit 1;
  select id into c_shopping  from public.categories where user_id = v_user_id and name = 'Shopping' limit 1;
  select id into c_gym       from public.categories where user_id = v_user_id and name = 'Gym' limit 1;
  select id into c_pharmacy  from public.categories where user_id = v_user_id and name = 'Pharmacy' limit 1;
  select id into c_amazon    from public.categories where user_id = v_user_id and name = 'Amazon' limit 1;
  select id into c_savings   from public.categories where user_id = v_user_id and name = 'Savings Transfer' limit 1;

  -- ── 4. Transactions ───────────────────────────────────────────────────────
  -- Positive amount_cents = expense  |  Negative = income

  insert into public.transactions
    (user_id, account_id, category_id, date, amount_cents, merchant_name, name, pending)
  values

  -- ═══ MAY 2026 ═══════════════════════════════════════════════════════════
  -- Income (negative = money in)
  (v_user_id, v_checking, c_income, '2026-05-01', -325000, null,         'Direct Deposit — Paycheck',    false),
  (v_user_id, v_checking, c_income, '2026-05-15', -325000, null,         'Direct Deposit — Paycheck',    false),
  -- Rent
  (v_user_id, v_checking, c_rent,   '2026-05-01', 165000,  null,         'ACH — Landlord April Rent',    false),
  -- Utilities
  (v_user_id, v_checking, c_utilities, '2026-05-03', 8740, 'Con Edison', 'Electric Bill',                false),
  (v_user_id, v_checking, c_internet,  '2026-05-05', 6999, 'Comcast',    'Internet & TV',                false),
  -- Groceries
  (v_user_id, v_cc, c_groceries, '2026-05-02',  8431, 'Whole Foods',  'Whole Foods Market',  false),
  (v_user_id, v_cc, c_groceries, '2026-05-08',  6218, 'Trader Joe''s','Trader Joe''s',       false),
  (v_user_id, v_cc, c_groceries, '2026-05-13',  5392, 'Kroger',       'Kroger',              false),
  -- Gas
  (v_user_id, v_cc, c_gas,       '2026-05-04',  5200, 'Shell',        'Shell Gas Station',   false),
  (v_user_id, v_cc, c_gas,       '2026-05-11',  4875, 'BP',           'BP Gas',              false),
  -- Restaurants
  (v_user_id, v_cc, c_restaurants, '2026-05-03',  3450, 'Chipotle',   'Chipotle Mexican Grill', false),
  (v_user_id, v_cc, c_restaurants, '2026-05-07',  8920, 'Olive Garden','Olive Garden',          false),
  (v_user_id, v_cc, c_restaurants, '2026-05-10',  2150, 'Panera Bread','Panera Bread',          false),
  (v_user_id, v_cc, c_restaurants, '2026-05-14',  6340, 'Chili''s',   'Chili''s Grill & Bar',  false),
  -- Coffee
  (v_user_id, v_cc, c_coffee,    '2026-05-01',   625, 'Starbucks',  'Starbucks',              false),
  (v_user_id, v_cc, c_coffee,    '2026-05-05',   540, 'Starbucks',  'Starbucks',              false),
  (v_user_id, v_cc, c_coffee,    '2026-05-09',   580, 'Dunkin',     'Dunkin'' Donuts',         false),
  (v_user_id, v_cc, c_coffee,    '2026-05-12',   625, 'Starbucks',  'Starbucks',              false),
  -- Streaming
  (v_user_id, v_cc, c_streaming, '2026-05-06',  1599, 'Netflix',    'Netflix.com',            false),
  (v_user_id, v_cc, c_streaming, '2026-05-06',  1399, 'Spotify',    'Spotify USA',            false),
  (v_user_id, v_cc, c_streaming, '2026-05-08',  1799, 'Disney+',    'Disney Plus',            false),
  -- Gym
  (v_user_id, v_cc, c_gym,       '2026-05-01',  4900, 'Planet Fitness','Planet Fitness',      false),
  -- Shopping / Amazon
  (v_user_id, v_cc, c_amazon,    '2026-05-02',  3499, 'Amazon',     'Amazon.com',             false),
  (v_user_id, v_cc, c_amazon,    '2026-05-09',  1899, 'Amazon',     'Amazon.com',             false),
  (v_user_id, v_cc, c_shopping,  '2026-05-13',  7250, 'Target',     'Target',                 false),
  -- Pharmacy
  (v_user_id, v_cc, c_pharmacy,  '2026-05-07',  2840, 'CVS',        'CVS Pharmacy',           false),
  -- Savings transfer
  (v_user_id, v_checking, c_savings, '2026-05-01', 50000, null,     'Transfer to Savings',    false),

  -- ═══ APRIL 2026 ══════════════════════════════════════════════════════════
  (v_user_id, v_checking, c_income, '2026-04-01', -325000, null,         'Direct Deposit — Paycheck',    false),
  (v_user_id, v_checking, c_income, '2026-04-15', -325000, null,         'Direct Deposit — Paycheck',    false),
  (v_user_id, v_checking, c_rent,   '2026-04-01', 165000,  null,         'ACH — Landlord April Rent',    false),
  (v_user_id, v_checking, c_utilities, '2026-04-03', 9210, 'Con Edison', 'Electric Bill',                false),
  (v_user_id, v_checking, c_internet,  '2026-04-05', 6999, 'Comcast',    'Internet & TV',                false),
  (v_user_id, v_cc, c_groceries, '2026-04-04',  7812, 'Whole Foods',  'Whole Foods Market',  false),
  (v_user_id, v_cc, c_groceries, '2026-04-10',  5940, 'Trader Joe''s','Trader Joe''s',       false),
  (v_user_id, v_cc, c_groceries, '2026-04-18',  6630, 'Kroger',       'Kroger',              false),
  (v_user_id, v_cc, c_groceries, '2026-04-25',  4200, 'Aldi',         'Aldi',                false),
  (v_user_id, v_cc, c_gas,       '2026-04-07',  5450, 'Shell',        'Shell Gas Station',   false),
  (v_user_id, v_cc, c_gas,       '2026-04-21',  5100, 'Exxon',        'Exxon Mobile',        false),
  (v_user_id, v_cc, c_restaurants, '2026-04-02',  4200, 'Chipotle',   'Chipotle Mexican Grill', false),
  (v_user_id, v_cc, c_restaurants, '2026-04-09', 12400, 'Texas Roadhouse','Texas Roadhouse', false),
  (v_user_id, v_cc, c_restaurants, '2026-04-15',  3800, 'Subway',     'Subway',              false),
  (v_user_id, v_cc, c_restaurants, '2026-04-22',  9150, 'Red Robin',  'Red Robin',           false),
  (v_user_id, v_cc, c_restaurants, '2026-04-28',  5500, 'Five Guys',  'Five Guys',           false),
  (v_user_id, v_cc, c_coffee,    '2026-04-03',   625, 'Starbucks',  'Starbucks',              false),
  (v_user_id, v_cc, c_coffee,    '2026-04-08',   540, 'Starbucks',  'Starbucks',              false),
  (v_user_id, v_cc, c_coffee,    '2026-04-14',   580, 'Dunkin',     'Dunkin'' Donuts',         false),
  (v_user_id, v_cc, c_coffee,    '2026-04-20',   625, 'Starbucks',  'Starbucks',              false),
  (v_user_id, v_cc, c_coffee,    '2026-04-27',   580, 'Dunkin',     'Dunkin'' Donuts',         false),
  (v_user_id, v_cc, c_streaming, '2026-04-06',  1599, 'Netflix',    'Netflix.com',            false),
  (v_user_id, v_cc, c_streaming, '2026-04-06',  1399, 'Spotify',    'Spotify USA',            false),
  (v_user_id, v_cc, c_streaming, '2026-04-08',  1799, 'Disney+',    'Disney Plus',            false),
  (v_user_id, v_cc, c_gym,       '2026-04-01',  4900, 'Planet Fitness','Planet Fitness',      false),
  (v_user_id, v_cc, c_amazon,    '2026-04-05',  5499, 'Amazon',     'Amazon.com',             false),
  (v_user_id, v_cc, c_amazon,    '2026-04-19',  2299, 'Amazon',     'Amazon.com',             false),
  (v_user_id, v_cc, c_shopping,  '2026-04-12', 13400, 'Target',     'Target',                 false),
  (v_user_id, v_cc, c_shopping,  '2026-04-24',  8900, 'Walmart',    'Walmart',                false),
  (v_user_id, v_cc, c_pharmacy,  '2026-04-11',  1890, 'Walgreens',  'Walgreens',              false),
  (v_user_id, v_checking, c_savings, '2026-04-01', 50000, null,     'Transfer to Savings',    false),

  -- ═══ MARCH 2026 ══════════════════════════════════════════════════════════
  (v_user_id, v_checking, c_income, '2026-03-01', -325000, null,         'Direct Deposit — Paycheck',    false),
  (v_user_id, v_checking, c_income, '2026-03-15', -325000, null,         'Direct Deposit — Paycheck',    false),
  (v_user_id, v_checking, c_rent,   '2026-03-01', 165000,  null,         'ACH — Landlord March Rent',    false),
  (v_user_id, v_checking, c_utilities, '2026-03-04', 11200,'Con Edison', 'Electric Bill',                false),
  (v_user_id, v_checking, c_internet,  '2026-03-05', 6999, 'Comcast',    'Internet & TV',                false),
  (v_user_id, v_cc, c_groceries, '2026-03-06',  9120, 'Whole Foods',  'Whole Foods Market',  false),
  (v_user_id, v_cc, c_groceries, '2026-03-13',  7340, 'Trader Joe''s','Trader Joe''s',       false),
  (v_user_id, v_cc, c_groceries, '2026-03-20',  6890, 'Kroger',       'Kroger',              false),
  (v_user_id, v_cc, c_gas,       '2026-03-08',  6120, 'Shell',        'Shell Gas Station',   false),
  (v_user_id, v_cc, c_gas,       '2026-03-22',  5890, 'BP',           'BP Gas',              false),
  (v_user_id, v_cc, c_restaurants, '2026-03-05',  5500, 'Applebee''s','Applebee''s',         false),
  (v_user_id, v_cc, c_restaurants, '2026-03-11',  7800, 'Chili''s',   'Chili''s Grill & Bar',false),
  (v_user_id, v_cc, c_restaurants, '2026-03-19',  4300, 'McDonald''s','McDonald''s',         false),
  (v_user_id, v_cc, c_restaurants, '2026-03-26',  9200, 'Outback',    'Outback Steakhouse',  false),
  (v_user_id, v_cc, c_coffee,    '2026-03-04',   625, 'Starbucks',  'Starbucks',              false),
  (v_user_id, v_cc, c_coffee,    '2026-03-10',   540, 'Starbucks',  'Starbucks',              false),
  (v_user_id, v_cc, c_coffee,    '2026-03-17',   580, 'Dunkin',     'Dunkin'' Donuts',         false),
  (v_user_id, v_cc, c_coffee,    '2026-03-24',   625, 'Starbucks',  'Starbucks',              false),
  (v_user_id, v_cc, c_streaming, '2026-03-06',  1599, 'Netflix',    'Netflix.com',            false),
  (v_user_id, v_cc, c_streaming, '2026-03-06',  1399, 'Spotify',    'Spotify USA',            false),
  (v_user_id, v_cc, c_streaming, '2026-03-08',  1799, 'Disney+',    'Disney Plus',            false),
  (v_user_id, v_cc, c_gym,       '2026-03-01',  4900, 'Planet Fitness','Planet Fitness',      false),
  (v_user_id, v_cc, c_amazon,    '2026-03-09',  8799, 'Amazon',     'Amazon.com — Electronics', false),
  (v_user_id, v_cc, c_amazon,    '2026-03-23',  3299, 'Amazon',     'Amazon.com',             false),
  (v_user_id, v_cc, c_shopping,  '2026-03-15', 15600, 'Target',     'Target',                 false),
  (v_user_id, v_cc, c_pharmacy,  '2026-03-18',  3450, 'CVS',        'CVS Pharmacy',           false),
  (v_user_id, v_checking, c_savings, '2026-03-01', 50000, null,     'Transfer to Savings',    false)

  on conflict (plaid_transaction_id) do nothing;

  raise notice 'Seed complete for user %', v_user_id;
end $$;
