BEGIN;
SET LOCAL search_path = katlapatla, pg_catalog;
SET LOCAL lock_timeout = '5s';
ALTER TABLE rounds DROP CONSTRAINT IF EXISTS rounds_rules_version_check;
ALTER TABLE rounds ADD CONSTRAINT rounds_rules_version_check CHECK (rules_version BETWEEN 1 AND 16) NOT VALID;
COMMIT;
ALTER TABLE katlapatla.rounds VALIDATE CONSTRAINT rounds_rules_version_check;
