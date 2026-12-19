"""Provision a standalone Katla Patla sandbox database and runtime role."""
from pathlib import Path
import os
import secrets
import subprocess

root = Path('/opt/erdapi/katlapatla/sandbox')
root.mkdir(mode=0o700, parents=True, exist_ok=True)
env_path = root / 'api.env'

def sql(database, statement):
    subprocess.run(['docker', 'exec', '-i', 'erdapi-prod-postgres-1', 'psql', '-Xq', '-v', 'ON_ERROR_STOP=1', '-U', 'erdapi_owner', '-d', database], input=statement, text=True, check=True)

if not env_path.exists():
    password = secrets.token_hex(32)
    sql('postgres', f"CREATE ROLE katlapatla_sandbox LOGIN PASSWORD '{password}';")
    fd = os.open(env_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    with os.fdopen(fd, 'w') as file:
        file.write(f'''NODE_ENV=test
APP_TENANT=katlapatla
HOST=0.0.0.0
API_URL=https://api-test.erdapi.com
SITE_ORIGIN=https://api-test.erdapi.com
DATABASE_URL=postgres://katlapatla_sandbox:{password}@postgres:5432/katlapatla_test_apple
DB_POOL_MAX=2
APPLE_TEAM_ID=F3F723W4SF
KATLA_APP_STORE_ID=6849362606
APP_STORE_PURCHASE_ENVIRONMENT=Sandbox
APP_STORE_PURCHASE_SETTLEMENT_ENABLED=true
APP_STORE_PURCHASE_ROOT_PATH=/run/apple/AppleRootCA-G3.cer
ADMOB_SSV_ENABLED=false
ACCOUNT_DELETION_ENABLED=true
''')
sql('postgres', """SELECT 'CREATE DATABASE katlapatla_test_apple OWNER erdapi_owner'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname='katlapatla_test_apple')
\\gexec
REVOKE CONNECT,TEMPORARY ON DATABASE katlapatla_test_apple FROM PUBLIC;
GRANT CONNECT ON DATABASE katlapatla_test_apple TO katlapatla_sandbox,evopanel_reader;
ALTER ROLE katlapatla_sandbox IN DATABASE katlapatla_test_apple SET search_path = katlapatla, pg_catalog;
ALTER ROLE evopanel_reader IN DATABASE katlapatla_test_apple SET search_path = katlapatla, pg_catalog;
""")
sql('katlapatla_test_apple', (root / 'schema.sql').read_text())
sql('katlapatla_test_apple', """GRANT USAGE ON SCHEMA katlapatla TO katlapatla_sandbox,evopanel_reader;
GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA katlapatla TO katlapatla_sandbox;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA katlapatla TO katlapatla_sandbox;
GRANT SELECT (id,full_name,provider_email,email,kind,status,deleted,created_at) ON katlapatla.users TO evopanel_reader;
GRANT SELECT (id,user_id,last_seen_at,expires_at,revoked_at) ON katlapatla.sessions TO evopanel_reader;
GRANT SELECT (user_id,revision,updated_at,payload) ON katlapatla.game_saves TO evopanel_reader;
""")
print('Katla Patla sandbox ready')
