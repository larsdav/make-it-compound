-- 0049 — drop the redundant non-unique partial index on category_rules.
-- Apply to: compound-core
--
-- idx_category_rules_scope_entity and idx_category_rules_scope_entity_unique
-- cover the exact same columns with the same partial predicate
-- (WHERE entity_id IS NOT NULL). The unique one already serves every read
-- path that the non-unique one did; keeping both costs write throughput on
-- every category_rules INSERT/UPDATE without any read benefit.
--
-- Safe: dropping a non-unique index never changes query results.

DROP INDEX IF EXISTS idx_category_rules_scope_entity;
