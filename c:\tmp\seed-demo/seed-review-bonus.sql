INSERT OR REPLACE INTO debts (id, user_id, name, type, balance_cents, original_balance_cents, apr_basis_points, min_payment_cents)
       VALUES ('demo-review-debt-auto', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 'Honda Auto Loan', 'auto', 980000, 2400000, 490, 41000);
INSERT OR REPLACE INTO net_worth_snapshots (id, user_id, month, net_worth_cents, assets_cents, debts_cents)
       VALUES ('demo-review-nw-5', 'd60d080d-7d96-413c-8bab-9840e107bf8e', '2026-01-01', 5694000, 5823000, 129000);
INSERT OR REPLACE INTO net_worth_snapshots (id, user_id, month, net_worth_cents, assets_cents, debts_cents)
       VALUES ('demo-review-nw-4', 'd60d080d-7d96-413c-8bab-9840e107bf8e', '2026-02-01', 5825200, 5952400, 127200);
INSERT OR REPLACE INTO net_worth_snapshots (id, user_id, month, net_worth_cents, assets_cents, debts_cents)
       VALUES ('demo-review-nw-3', 'd60d080d-7d96-413c-8bab-9840e107bf8e', '2026-03-01', 5956400, 6081800, 125400);
INSERT OR REPLACE INTO net_worth_snapshots (id, user_id, month, net_worth_cents, assets_cents, debts_cents)
       VALUES ('demo-review-nw-2', 'd60d080d-7d96-413c-8bab-9840e107bf8e', '2026-04-01', 6087600, 6211200, 123600);
INSERT OR REPLACE INTO net_worth_snapshots (id, user_id, month, net_worth_cents, assets_cents, debts_cents)
       VALUES ('demo-review-nw-1', 'd60d080d-7d96-413c-8bab-9840e107bf8e', '2026-05-01', 6218800, 6340600, 121800);
INSERT OR REPLACE INTO net_worth_snapshots (id, user_id, month, net_worth_cents, assets_cents, debts_cents)
       VALUES ('demo-review-nw-0', 'd60d080d-7d96-413c-8bab-9840e107bf8e', '2026-06-01', 6350000, 6470000, 120000);
INSERT OR REPLACE INTO budget_health_scores (id, user_id, score, score_date, components)
     VALUES ('demo-review-bhs', 'd60d080d-7d96-413c-8bab-9840e107bf8e', 88, '2026-06-22', '{"spendingVsBudget":88,"savingsRate":88,"categoryConsistency":88,"engagement":90}');
