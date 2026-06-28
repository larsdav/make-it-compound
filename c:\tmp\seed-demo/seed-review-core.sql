INSERT OR REPLACE INTO profiles (id, full_name, role, status, onboarding_completed_at, coach_connection_code, last_active_at)
     VALUES ('7e7e3f40-b9b4-4550-a443-a70ed1874fba', 'Jordan Avery', 'coach', 'active', '2026-02-26T14:30:39.269Z', 'MIC-REV01', '2026-06-26T14:30:39.269Z');
INSERT OR REPLACE INTO coach_profiles (id, display_name, bio, specialties, email, application_status, approved_at, is_accepting_clients, client_limit)
     VALUES ('7e7e3f40-b9b4-4550-a443-a70ed1874fba', 'Jordan Avery, AFC®', 'Accredited Financial Counselor helping families build savings habits and pay down debt.', '["debt payoff","budgeting","first-time savers"]', 'review-coach@makeitcompound.com', 'approved', '2026-02-26T14:30:39.269Z', 1, 30);
INSERT OR REPLACE INTO coach_subscriptions (id, coach_id, plan, status, client_limit, current_period_ends_at)
     VALUES ('review-coachsub', '7e7e3f40-b9b4-4550-a443-a70ed1874fba', 'growth', 'active', 30, '2026-07-26T14:30:39.269Z');
INSERT OR REPLACE INTO profiles (id, full_name, role, status, onboarding_completed_at, last_active_at, monthly_income_cents, pretax_401k_cents, pretax_match_cents, pretax_hsa_cents, gross_income_cents, pretax_source, created_at)
     VALUES ('d60d080d-7d96-413c-8bab-9840e107bf8e', 'Sarah Henderson', 'customer', 'active', '2025-12-08T14:30:39.269Z', '2026-06-25T14:30:39.269Z', 800000, 80000, 40000, 25000, 1050000, 'manual', '2025-10-15T00:00:00.000Z');
INSERT OR REPLACE INTO subscriptions (id, user_id, plan, status, current_period_ends_at)
     VALUES ('review-sub', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'monthly', 'active', '2026-07-26T14:30:39.269Z');
INSERT OR REPLACE INTO budget_setup (id, user_id, budget_method, setup_version, monthly_income_cents, method_data, completed_at, created_at, updated_at)
     VALUES ('review-setup', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'plan_ahead', 1, 800000, '{"fixed_total_cents":330000,"daytoday_budget_cents":270000,"sinking_total_cents":150000}', '2026-04-27T14:30:39.269Z', '2026-04-15T00:00:00.000Z', '2026-04-27T14:30:39.269Z');
INSERT OR REPLACE INTO coach_connections (id, customer_id, coach_id, status, invited_at, accepted_at)
     VALUES ('review-conn', 'd60d080d-7d96-413c-8bab-9840e107bf8e', '7e7e3f40-b9b4-4550-a443-a70ed1874fba', 'active', '2025-12-15T00:00:00.000Z', '2025-12-15T00:00:00.000Z');
INSERT OR REPLACE INTO plaid_items (id, user_id, item_id, access_token_encrypted, institution_name, status, last_synced_at, requires_reauth_at, last_error)
     VALUES ('demo-review-item', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'demo-review-item', 'demo-encrypted-token', 'Chase', 'active', '2026-06-26T14:30:39.269Z', NULL, NULL);
INSERT OR REPLACE INTO accounts (id, user_id, name, mask, type, subtype, institution_name, current_balance_cents, available_balance_cents, is_manual, plaid_account_id, plaid_item_id, balance_updated_at)
       VALUES ('demo-review-acct-chk', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'Chase Total Checking', '1021', 'depository', 'checking', 'Chase', 420000, 420000, 0, 'demo-review-acct-chk', 'demo-review-item', '2026-06-25T14:30:39.269Z');
INSERT OR REPLACE INTO accounts (id, user_id, name, mask, type, subtype, institution_name, current_balance_cents, available_balance_cents, is_manual, plaid_account_id, plaid_item_id, balance_updated_at)
       VALUES ('demo-review-acct-sav', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'Chase Savings', '1021', 'depository', 'savings', 'Chase', 1850000, 1850000, 0, 'demo-review-acct-sav', 'demo-review-item', '2026-06-25T14:30:39.269Z');
INSERT OR REPLACE INTO accounts (id, user_id, name, mask, type, subtype, institution_name, current_balance_cents, available_balance_cents, is_manual, plaid_account_id, plaid_item_id, balance_updated_at)
       VALUES ('demo-review-acct-cc', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'Chase Sapphire', '1014', 'credit', 'credit card', 'Chase', 120000, 120000, 0, 'demo-review-acct-cc', 'demo-review-item', '2026-06-25T14:30:39.269Z');
INSERT OR REPLACE INTO accounts (id, user_id, name, mask, type, subtype, institution_name, current_balance_cents, available_balance_cents, is_manual, plaid_account_id, plaid_item_id, balance_updated_at)
       VALUES ('demo-review-acct-inv', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'Fidelity Brokerage', '1021', 'investment', 'other', 'Chase', 4200000, 4200000, 0, 'demo-review-acct-inv', 'demo-review-item', '2026-06-25T14:30:39.269Z');
INSERT OR REPLACE INTO categories (id, user_id, name, kind, is_income, icon, color, sort_order)
       VALUES ('demo-review-cat-income', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'Paycheck', 'income', 1, '💵', '#10b981', 0);
INSERT OR REPLACE INTO categories (id, user_id, name, kind, is_income, icon, color, sort_order)
       VALUES ('demo-review-cat-housing', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'Housing', 'expense', 0, '🏠', '#6366f1', 1);
INSERT OR REPLACE INTO categories (id, user_id, name, kind, is_income, icon, color, sort_order)
       VALUES ('demo-review-cat-groceries', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'Groceries', 'expense', 0, '🛒', '#f59e0b', 2);
INSERT OR REPLACE INTO categories (id, user_id, name, kind, is_income, icon, color, sort_order)
       VALUES ('demo-review-cat-restaurants', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'Restaurants', 'expense', 0, '🍽️', '#f97316', 3);
INSERT OR REPLACE INTO categories (id, user_id, name, kind, is_income, icon, color, sort_order)
       VALUES ('demo-review-cat-transport', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'Transportation', 'expense', 0, '🚗', '#7c3aed', 4);
INSERT OR REPLACE INTO categories (id, user_id, name, kind, is_income, icon, color, sort_order)
       VALUES ('demo-review-cat-utilities', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'Utilities', 'expense', 0, '💡', '#8b5cf6', 5);
INSERT OR REPLACE INTO categories (id, user_id, name, kind, is_income, icon, color, sort_order)
       VALUES ('demo-review-cat-shopping', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'Shopping', 'expense', 0, '🛍️', '#ec4899', 6);
INSERT OR REPLACE INTO categories (id, user_id, name, kind, is_income, icon, color, sort_order)
       VALUES ('demo-review-cat-healthcare', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'Healthcare', 'expense', 0, '🏥', '#dc2626', 7);
INSERT OR REPLACE INTO categories (id, user_id, name, kind, is_income, icon, color, sort_order)
       VALUES ('demo-review-cat-entertainment', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'Entertainment', 'expense', 0, '🎬', '#0ea5e9', 8);
INSERT OR REPLACE INTO categories (id, user_id, name, kind, is_income, icon, color, sort_order)
       VALUES ('demo-review-cat-subscriptions', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'Subscriptions', 'expense', 0, '📺', '#06b6d4', 9);
INSERT OR REPLACE INTO categories (id, user_id, name, kind, is_income, icon, color, sort_order)
       VALUES ('demo-review-cat-insurance', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'Insurance', 'expense', 0, '🛡️', '#0891b2', 10);
INSERT OR REPLACE INTO categories (id, user_id, name, kind, is_income, icon, color, sort_order)
       VALUES ('demo-review-cat-transfer', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'Account transfer', 'transfer', 0, '🔁', '#64748b', 11);
INSERT OR REPLACE INTO categories (id, user_id, name, kind, is_income, icon, color, sort_order)
       VALUES ('demo-review-cat-ccpay', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'Credit card payment', 'transfer', 0, '💳', '#94a3b8', 12);
INSERT OR REPLACE INTO budgets (id, user_id, category_id, month, amount_cents)
       VALUES ('demo-review-budget-housing', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'demo-review-cat-housing', '2026-06-01', 210526);
INSERT OR REPLACE INTO budgets (id, user_id, category_id, month, amount_cents)
       VALUES ('demo-review-budget-groceries', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'demo-review-cat-groceries', '2026-06-01', 94737);
INSERT OR REPLACE INTO budgets (id, user_id, category_id, month, amount_cents)
       VALUES ('demo-review-budget-restaurants', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'demo-review-cat-restaurants', '2026-06-01', 57895);
INSERT OR REPLACE INTO budgets (id, user_id, category_id, month, amount_cents)
       VALUES ('demo-review-budget-transport', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'demo-review-cat-transport', '2026-06-01', 47368);
INSERT OR REPLACE INTO budgets (id, user_id, category_id, month, amount_cents)
       VALUES ('demo-review-budget-utilities', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'demo-review-cat-utilities', '2026-06-01', 36842);
INSERT OR REPLACE INTO budgets (id, user_id, category_id, month, amount_cents)
       VALUES ('demo-review-budget-shopping', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'demo-review-cat-shopping', '2026-06-01', 52632);
INSERT OR REPLACE INTO budgets (id, user_id, category_id, month, amount_cents)
       VALUES ('demo-review-budget-healthcare', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'demo-review-cat-healthcare', '2026-06-01', 26316);
INSERT OR REPLACE INTO budgets (id, user_id, category_id, month, amount_cents)
       VALUES ('demo-review-budget-entertainment', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'demo-review-cat-entertainment', '2026-06-01', 31579);
INSERT OR REPLACE INTO budgets (id, user_id, category_id, month, amount_cents)
       VALUES ('demo-review-budget-subscriptions', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'demo-review-cat-subscriptions', '2026-06-01', 12632);
INSERT OR REPLACE INTO budgets (id, user_id, category_id, month, amount_cents)
       VALUES ('demo-review-budget-insurance', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'demo-review-cat-insurance', '2026-06-01', 29474);
INSERT OR REPLACE INTO goals (id, user_id, name, type, target_amount_cents, current_amount_cents, target_date, status, emoji, created_at)
       VALUES ('demo-review-goal-ef', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'Emergency Fund', 'emergency_fund', 1500000, 1500000, NULL, 'active', '🛟', '2026-01-15T00:00:00.000Z');
INSERT OR REPLACE INTO goals (id, user_id, name, type, target_amount_cents, current_amount_cents, target_date, status, emoji, created_at)
       VALUES ('demo-review-goal-hawaii', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'Hawaii Trip', 'sinking_fund', 500000, 320000, '2026-10-15', 'active', '🏝️', '2026-01-15T00:00:00.000Z');
INSERT OR REPLACE INTO goals (id, user_id, name, type, target_amount_cents, current_amount_cents, target_date, status, emoji, created_at)
       VALUES ('demo-review-goal-house', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'House Down Payment', 'savings', 5000000, 1200000, '2029-06-15', 'active', '🏡', '2026-01-15T00:00:00.000Z');
