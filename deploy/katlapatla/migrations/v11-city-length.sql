BEGIN;
SET LOCAL lock_timeout = '3s';
-- V11 changes only the city completion reward. Preserve all historical rounds.
ALTER TABLE katlapatla.rounds DROP CONSTRAINT IF EXISTS rounds_rules_version_check;
ALTER TABLE katlapatla.rounds ADD CONSTRAINT rounds_rules_version_check CHECK (rules_version IN (1,2,3,4,5,6,7,8,9,10,11)) NOT VALID;
COMMIT;
ALTER TABLE katlapatla.rounds VALIDATE CONSTRAINT rounds_rules_version_check;
