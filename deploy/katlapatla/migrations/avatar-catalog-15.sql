BEGIN;
SET LOCAL lock_timeout = '3s';
ALTER TABLE katlapatla.ranking_profiles DROP CONSTRAINT IF EXISTS ranking_profiles_avatar_check;
ALTER TABLE katlapatla.ranking_profiles ADD CONSTRAINT ranking_profiles_avatar_check CHECK(avatar BETWEEN 0 AND 14) NOT VALID;
COMMIT;
ALTER TABLE katlapatla.ranking_profiles VALIDATE CONSTRAINT ranking_profiles_avatar_check;
