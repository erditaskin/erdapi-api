BEGIN;
SET LOCAL search_path = katlapatla, pg_catalog;
ALTER TABLE rounds DROP CONSTRAINT IF EXISTS rounds_rules_version_check;
ALTER TABLE rounds ADD CONSTRAINT rounds_rules_version_check CHECK (rules_version BETWEEN 1 AND 14) NOT VALID;
COMMIT;
ALTER TABLE katlapatla.rounds VALIDATE CONSTRAINT rounds_rules_version_check;
