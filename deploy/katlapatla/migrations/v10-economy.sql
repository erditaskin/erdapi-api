BEGIN;
SET LOCAL lock_timeout = '3s';
-- Snapshot already collected cards before introducing rewards. This is an
-- exclusion-only migration, so unverified cloud data can never mint diamonds.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'katlapatla.rounds'::regclass
      AND conname = 'rounds_rules_version_check'
      AND pg_get_constraintdef(oid) ~ '(^|[^0-9])10([^0-9]|$)'
  ) THEN
    INSERT INTO katlapatla.wallet_transactions(user_id,request_id,kind,fingerprint,life_delta,diamond_delta)
    SELECT DISTINCT saves.user_id, 'card:' || ((card->>'kind')::int * 3 + (card->>'tier')::int),
           'card_legacy','v10-legacy-collection',0,0
    FROM katlapatla.game_saves saves
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(saves.payload->'cards') = 'array'
           THEN saves.payload->'cards' ELSE '[]'::jsonb END
    ) AS card
    WHERE card->>'kind' ~ '^[0-7]$' AND card->>'tier' ~ '^[0-2]$'
    ON CONFLICT DO NOTHING;
  END IF;
END $$;
ALTER TABLE katlapatla.rounds ADD COLUMN IF NOT EXISTS ranking_score bigint CHECK (ranking_score>=0 AND ranking_score<=score);
ALTER TABLE katlapatla.rounds DROP CONSTRAINT IF EXISTS rounds_rules_version_check;
ALTER TABLE katlapatla.rounds ADD CONSTRAINT rounds_rules_version_check CHECK (rules_version IN (1,2,3,4,5,6,7,8,9,10)) NOT VALID;
COMMIT;
ALTER TABLE katlapatla.rounds VALIDATE CONSTRAINT rounds_rules_version_check;
CREATE INDEX CONCURRENTLY IF NOT EXISTS completed_rounds_owner_level_score ON katlapatla.rounds(user_id,level,score DESC) WHERE completed_at IS NOT NULL;
