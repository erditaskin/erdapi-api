-- Apply only to the dedicated puffloop database as its migration owner.
BEGIN;
DO $$ BEGIN
 IF current_database() NOT LIKE 'puffloop\_%' ESCAPE '\' THEN RAISE EXCEPTION 'Puffloop database required'; END IF;
END $$;
CREATE SCHEMA IF NOT EXISTS puffloop;
SET LOCAL search_path = puffloop, pg_catalog;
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
CREATE TABLE IF NOT EXISTS ranking_name_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), reporter_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, name text NOT NULL, revision integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),resolved_at timestamptz,resolved_by uuid,UNIQUE(reporter_id,target_id,revision)
);
CREATE TABLE IF NOT EXISTS ranking_name_notices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),read_at timestamptz,previous_name text,assigned_name text
);
CREATE TABLE IF NOT EXISTS game_saves (user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,revision bigint NOT NULL CHECK(revision>0),payload jsonb NOT NULL,updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS game_save_receipts (user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,request_id uuid NOT NULL,fingerprint text NOT NULL,revision bigint NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,request_id));
CREATE TABLE IF NOT EXISTS game_save_history (user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,revision bigint NOT NULL,payload jsonb NOT NULL,archived_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,revision));
CREATE TABLE IF NOT EXISTS game_save_migrations (user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,migration_id text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(user_id,migration_id));
CREATE TABLE IF NOT EXISTS account_deletions (request_id uuid PRIMARY KEY,owner_id uuid NOT NULL UNIQUE,receipt_hash text NOT NULL,status text NOT NULL DEFAULT 'requested',apple_revoked_at timestamptz,created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS rounds (
  id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES ranking_profiles(user_id) ON DELETE CASCADE,
  score bigint NOT NULL CHECK(score>=0), stars integer NOT NULL CHECK(stars>=0), combo integer NOT NULL,
  daily_id integer, completed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS high_scores ON rounds(user_id,completed_at,score) WHERE completed_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS economy_purchases (
  environment text NOT NULL, transaction_id text NOT NULL, user_id uuid NOT NULL REFERENCES users(id),
  product_id text NOT NULL, stars integer NOT NULL CHECK(stars>0),
  purchased_at timestamptz NOT NULL DEFAULT now(), refunded_at timestamptz,
  PRIMARY KEY(environment,transaction_id)
);
CREATE TABLE IF NOT EXISTS economy_ad_intents (
  id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id), round_id uuid NOT NULL,
  kind text NOT NULL, transaction_id text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),expires_at timestamptz NOT NULL,redeemed_at timestamptz
);
CREATE INDEX IF NOT EXISTS ad_user ON economy_ad_intents(user_id,created_at);
ALTER TABLE rounds ADD COLUMN IF NOT EXISTS personal_score bigint;
DO $$ BEGIN
 IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='economy_ad_intents'::regclass AND conname='puffloop_ad_kinds_v2') THEN
 ALTER TABLE economy_ad_intents DROP CONSTRAINT IF EXISTS economy_ad_intents_kind_check;
 ALTER TABLE economy_ad_intents ADD CONSTRAINT puffloop_ad_kinds_v2 CHECK(kind IN ('revive','double','gift','ticket'));
 END IF;
END $$;
CREATE TABLE IF NOT EXISTS duels (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner uuid NOT NULL REFERENCES ranking_profiles(user_id) ON DELETE CASCADE,
 round_id uuid NOT NULL, turn int NOT NULL, board jsonb NOT NULL, points int NOT NULL, combo int NOT NULL,
 starts integer NOT NULL DEFAULT 0, best_combo integer NOT NULL DEFAULT 0, best_points int NOT NULL DEFAULT 0,
 expires_at timestamptz NOT NULL DEFAULT now()+interval '7 days', UNIQUE(owner,round_id,turn)
);
CREATE INDEX IF NOT EXISTS duel_expiry ON duels(expires_at);
CREATE TABLE IF NOT EXISTS loop_events (
 user_id uuid NOT NULL REFERENCES ranking_profiles(user_id) ON DELETE CASCADE,
 id uuid NOT NULL, event text NOT NULL, mode text NOT NULL, amount bigint NOT NULL, currency text,
 occurred_at timestamptz NOT NULL, variant text NOT NULL, PRIMARY KEY(user_id,id)
);
CREATE INDEX IF NOT EXISTS loop_event_time ON loop_events(occurred_at);
CREATE TABLE IF NOT EXISTS loop_experiments (
 name text PRIMARY KEY, percent int NOT NULL CHECK(percent BETWEEN 0 AND 100)
);
INSERT INTO loop_experiments VALUES('offers-v1',50) ON CONFLICT DO NOTHING;
COMMIT;
