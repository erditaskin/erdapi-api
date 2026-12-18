"""Provision only the Katla Patla production database and panel entry."""
from pathlib import Path
import os
import secrets
import subprocess
root=Path('/opt/erdapi/katlapatla')
root.mkdir(mode=0o700,parents=True,exist_ok=True)
env_path=root/'api.env'
def sql(database,statement):
    subprocess.run(['docker','exec','-i','erdapi-prod-postgres-1','psql','-Xq','-v','ON_ERROR_STOP=1','-U','erdapi_owner','-d',database],input=statement,text=True,check=True)
if not env_path.exists():
    password=secrets.token_hex(32)
    sql('postgres',f"CREATE ROLE katlapatla_runtime LOGIN PASSWORD '{password}';")
    fd=os.open(env_path,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600)
    with os.fdopen(fd,'w') as file:
        file.write(f'''NODE_ENV=production
APP_TENANT=katlapatla
HOST=0.0.0.0
API_URL=https://api.erdapi.com
SITE_ORIGIN=https://api.erdapi.com
DATABASE_URL=postgres://katlapatla_runtime:{password}@postgres:5432/katlapatla_prod
DB_POOL_MAX=2
ACCOUNT_DELETION_ENABLED=true
''')
sql('postgres',"""SELECT 'CREATE DATABASE katlapatla_prod OWNER erdapi_owner'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname='katlapatla_prod')
\\gexec
REVOKE CONNECT,TEMPORARY ON DATABASE katlapatla_prod FROM PUBLIC;
GRANT CONNECT ON DATABASE katlapatla_prod TO katlapatla_runtime,evopanel_reader;
ALTER ROLE katlapatla_runtime IN DATABASE katlapatla_prod SET search_path = katlapatla, pg_catalog;
ALTER ROLE evopanel_reader IN DATABASE katlapatla_prod SET search_path = katlapatla, pg_catalog;
""")
sql('katlapatla_prod',(root/'schema.sql').read_text())
sql('katlapatla_prod',"""GRANT USAGE ON SCHEMA katlapatla TO katlapatla_runtime,evopanel_reader;
GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA katlapatla TO katlapatla_runtime;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA katlapatla TO katlapatla_runtime;
GRANT SELECT (id,full_name,provider_email,email,kind,status,deleted,created_at) ON katlapatla.users TO evopanel_reader;
GRANT SELECT (id,user_id,last_seen_at,expires_at,revoked_at) ON katlapatla.sessions TO evopanel_reader;
GRANT SELECT (user_id,revision,updated_at,payload) ON katlapatla.game_saves TO evopanel_reader;
""")
sql('evopanel_local',"""INSERT INTO apps(id,label,database_name,resources)
VALUES ('katlapatla','Katla Patla','katlapatla_prod',ARRAY['users','sessions','saves'])
ON CONFLICT(id) DO UPDATE SET database_name=excluded.database_name,resources=excluded.resources
WHERE apps.database_name IS NULL OR apps.database_name=excluded.database_name;""")
print('Katla Patla production schema and panel entry provisioned')
