-- Apply only to the dedicated katlapatla database as its migration owner.
BEGIN;
CREATE SCHEMA IF NOT EXISTS katlapatla;
SET LOCAL search_path = katlapatla, pg_catalog;
CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), kind text NOT NULL DEFAULT 'guest' CHECK(kind IN ('guest','registered')),
  status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','deleting')), email text, provider_email text,
  deleted boolean NOT NULL DEFAULT false, full_name text, guest_request_hash text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(email,deleted)
);
CREATE TABLE IF NOT EXISTS identities (provider text NOT NULL, subject text NOT NULL, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY(provider,subject));
CREATE INDEX IF NOT EXISTS identities_owner ON identities(user_id);
CREATE TABLE IF NOT EXISTS sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE, expires_at timestamptz NOT NULL, authenticated_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(), revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS sessions_owner ON sessions(user_id);
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
CREATE TABLE IF NOT EXISTS user_devices (user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,device_id uuid NOT NULL,os text NOT NULL CHECK(os IN ('ios','android')),last_seen_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,device_id));
CREATE TABLE IF NOT EXISTS oauth_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), provider text NOT NULL, state_hash text NOT NULL UNIQUE,
  challenge text NOT NULL, nonce text NOT NULL, provider_verifier text NOT NULL,
  owner_id uuid REFERENCES users(id) ON DELETE CASCADE, session_id uuid REFERENCES sessions(id) ON DELETE CASCADE,
  reauthenticate integer NOT NULL DEFAULT 0, verified_identity jsonb, code_hash text UNIQUE, expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS oauth_expiry ON oauth_attempts(expires_at);
CREATE TABLE IF NOT EXISTS ranking_profiles (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, number serial NOT NULL UNIQUE,
  username text, username_key text UNIQUE, name_revision integer NOT NULL DEFAULT 0,
  avatar integer NOT NULL DEFAULT 3 CHECK(avatar BETWEEN 0 AND 14)
);
ALTER TABLE ranking_profiles DROP CONSTRAINT IF EXISTS ranking_profiles_avatar_check;
ALTER TABLE ranking_profiles ADD CONSTRAINT ranking_profiles_avatar_check CHECK(avatar BETWEEN 0 AND 14);
CREATE TABLE IF NOT EXISTS ranking_name_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reporter_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, name text NOT NULL, revision integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),resolved_at timestamptz,resolved_by uuid,UNIQUE(reporter_id,target_id,revision)
);
CREATE TABLE IF NOT EXISTS ranking_name_notices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),read_at timestamptz,previous_name text,assigned_name text
);
CREATE TABLE IF NOT EXISTS rounds (
  id uuid PRIMARY KEY,user_id uuid NOT NULL REFERENCES ranking_profiles(user_id) ON DELETE CASCADE,
  seed bigint NOT NULL CHECK(seed BETWEEN 0 AND 4294967295), rules_version smallint NOT NULL DEFAULT 3 CHECK(rules_version BETWEEN 1 AND 15), level integer NOT NULL DEFAULT 1 CHECK(level BETWEEN 1 AND 1000000000), created_at timestamptz NOT NULL DEFAULT now(),
  score bigint CHECK(score>0), ranking_score bigint CHECK(ranking_score>=0 AND ranking_score<=score), highest_blast integer CHECK(highest_blast>0),fingerprint text,completed_at timestamptz,
  CHECK((completed_at IS NULL AND score IS NULL AND highest_blast IS NULL AND fingerprint IS NULL)
    OR (completed_at IS NOT NULL AND score IS NOT NULL AND highest_blast IS NOT NULL AND fingerprint IS NOT NULL))
);
ALTER TABLE rounds ADD COLUMN IF NOT EXISTS won boolean;
ALTER TABLE rounds ADD COLUMN IF NOT EXISTS ranking_score bigint CHECK(ranking_score>=0 AND ranking_score<=score);
ALTER TABLE rounds ADD COLUMN IF NOT EXISTS rules_version smallint NOT NULL DEFAULT 1;
ALTER TABLE rounds DROP CONSTRAINT IF EXISTS rounds_rules_version_check;
ALTER TABLE rounds ADD CONSTRAINT rounds_rules_version_check CHECK(rules_version BETWEEN 1 AND 15);
ALTER TABLE rounds ALTER COLUMN rules_version SET DEFAULT 3;
ALTER TABLE rounds ADD COLUMN IF NOT EXISTS level integer NOT NULL DEFAULT 1;
ALTER TABLE rounds DROP CONSTRAINT IF EXISTS rounds_level_check;
ALTER TABLE rounds ADD CONSTRAINT rounds_level_check CHECK(level BETWEEN 1 AND 1000000000);
CREATE INDEX IF NOT EXISTS completed_rounds_owner_date ON rounds(user_id,completed_at) INCLUDE(score) WHERE completed_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS completed_rounds_owner_level_score ON rounds(user_id,level,score DESC) WHERE completed_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS game_saves (user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,revision bigint NOT NULL CHECK(revision>0),payload jsonb NOT NULL,updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS game_save_receipts (user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,request_id uuid NOT NULL,fingerprint text NOT NULL,revision bigint NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,request_id));
CREATE TABLE IF NOT EXISTS game_save_history (user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,revision bigint NOT NULL,payload jsonb NOT NULL,archived_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,revision));
CREATE TABLE IF NOT EXISTS game_save_migrations (user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,migration_id text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,migration_id));
CREATE TABLE IF NOT EXISTS account_deletions (request_id uuid PRIMARY KEY,owner_id uuid NOT NULL UNIQUE,receipt_hash text NOT NULL,status text NOT NULL DEFAULT 'requested',apple_revoked_at timestamptz,created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS player_wallets (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  lives smallint NOT NULL DEFAULT 5 CHECK(lives BETWEEN 0 AND 5),
  diamonds integer NOT NULL DEFAULT 20 CHECK(diamonds>=0),
  gold bigint NOT NULL DEFAULT 20 CHECK(gold>=0),
  xp bigint NOT NULL DEFAULT 0 CHECK(xp>=0),
  economy_v12_initialized boolean NOT NULL DEFAULT true,
  level integer NOT NULL DEFAULT 1 CHECK(level BETWEEN 1 AND 1000000000),
  refill_at timestamptz,
  event_at timestamptz,
  CHECK((lives=5 AND refill_at IS NULL) OR (lives<5 AND refill_at IS NOT NULL))
);
-- Migrate existing prototype users once. New wallets start with level 1 and
-- can subsequently advance only by verified v7 rounds.
INSERT INTO player_wallets(user_id,level)
SELECT u.id, GREATEST(1, COALESCE((s.payload->>'level')::int, 1))
FROM users u LEFT JOIN game_saves s ON s.user_id=u.id
WHERE NOT u.deleted ON CONFLICT (user_id) DO NOTHING;
CREATE TABLE IF NOT EXISTS wallet_transactions (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id text NOT NULL, kind text NOT NULL, fingerprint text NOT NULL,
  life_delta smallint NOT NULL, diamond_delta integer NOT NULL,
  gold_delta bigint NOT NULL DEFAULT 0, xp_delta bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(user_id,request_id)
);
ALTER TABLE player_wallets ADD COLUMN IF NOT EXISTS gold bigint NOT NULL DEFAULT 20 CHECK(gold>=0);
ALTER TABLE player_wallets ADD COLUMN IF NOT EXISTS xp bigint NOT NULL DEFAULT 0 CHECK(xp>=0);
ALTER TABLE player_wallets ADD COLUMN IF NOT EXISTS economy_v12_initialized boolean NOT NULL DEFAULT false;
UPDATE player_wallets w SET gold=GREATEST(w.gold,COALESCE((s.payload->>'coins')::bigint,20)),economy_v12_initialized=true FROM game_saves s WHERE s.user_id=w.user_id AND NOT w.economy_v12_initialized;
UPDATE player_wallets SET economy_v12_initialized=true WHERE NOT economy_v12_initialized;
ALTER TABLE player_wallets ALTER COLUMN economy_v12_initialized SET DEFAULT true;
ALTER TABLE wallet_transactions ADD COLUMN IF NOT EXISTS gold_delta bigint NOT NULL DEFAULT 0;
ALTER TABLE wallet_transactions ADD COLUMN IF NOT EXISTS xp_delta bigint NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS round_streams (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id uuid NOT NULL, root bigint NOT NULL CHECK(root BETWEEN 0 AND 4294967295),
  next_sequence integer NOT NULL DEFAULT 0 CHECK(next_sequence>=0),
  PRIMARY KEY(user_id,device_id)
);
CREATE TABLE IF NOT EXISTS economy_rounds (
  id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id uuid NOT NULL, sequence integer NOT NULL, fingerprint text NOT NULL,
  won boolean NOT NULL, abandoned boolean NOT NULL, score bigint NOT NULL,
  highest_blast integer NOT NULL, completed_at timestamptz NOT NULL,
  UNIQUE(user_id,device_id,sequence)
);
CREATE TABLE IF NOT EXISTS economy_ad_intents (
  id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK(kind IN ('life','diamond')), reward_day date NOT NULL,
  expires_at timestamptz NOT NULL, transaction_id text UNIQUE, redeemed_at timestamptz
);
CREATE INDEX IF NOT EXISTS economy_ads_owner_day ON economy_ad_intents(user_id,reward_day,kind);
CREATE TABLE IF NOT EXISTS economy_purchases (
  store text NOT NULL, environment text NOT NULL, transaction_id text NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, product_id text NOT NULL,
  diamonds integer NOT NULL CHECK(diamonds>0), credited_at timestamptz NOT NULL DEFAULT now(),
  refunded_at timestamptz, PRIMARY KEY(store,environment,transaction_id)
);
COMMIT;
