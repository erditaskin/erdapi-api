"""Run on the ErdAPI host after placing schema.sql next to this script."""
from pathlib import Path
import os
import secrets
import subprocess
import sys

sandbox = {"sandbox": True, "production": False}[sys.argv[1]]
role = "puffloop_sandbox" if sandbox else "puffloop_runtime"
database = "puffloop_test_apple" if sandbox else "puffloop_prod"
root = Path("/opt/erdapi/puffloop") / ("sandbox" if sandbox else "production")
origin = "https://api-test.erdapi.com" if sandbox else "https://api.erdapi.com"
root.mkdir(mode=0o700, parents=True, exist_ok=True)
env_path = root / "api.env"

def sql(db, statement):
    subprocess.run(["docker","exec","-i","erdapi-prod-postgres-1","psql","-Xq","-v","ON_ERROR_STOP=1",
                    "-U","erdapi_owner","-d",db], input=statement,text=True,check=True)

if not env_path.exists():
    password = secrets.token_hex(32)
    sql("postgres",f"CREATE ROLE {role} LOGIN PASSWORD '{password}';")
    with os.fdopen(os.open(env_path,os.O_CREAT | os.O_EXCL | os.O_WRONLY,0o600),"w") as file:
        file.write(f"""NODE_ENV={'test' if sandbox else 'production'}
APP_TENANT=puffloop
HOST=0.0.0.0
API_URL={origin}
SITE_ORIGIN={origin}
DATABASE_URL=postgres://{role}:{password}@postgres:5432/{database}
DB_POOL_MAX=2
LOG_LEVEL=warn
ACCOUNT_DELETION_ENABLED=true
APP_STORE_PURCHASE_ENVIRONMENT={'Sandbox' if sandbox else 'Production'}
APP_STORE_PURCHASE_SETTLEMENT_ENABLED=false
APP_STORE_PURCHASE_ROOT_PATH=/run/apple/AppleRootCA-G3.cer
ADMOB_SSV_ENABLED=false
""")
sql("postgres",f"""SELECT 'CREATE DATABASE {database} OWNER erdapi_owner'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname='{database}')
\\gexec
REVOKE ALL ON DATABASE {database} FROM PUBLIC;
GRANT CONNECT ON DATABASE {database} TO {role},evopanel_reader;
ALTER ROLE {role} IN DATABASE {database} SET search_path = puffloop, pg_catalog;
ALTER ROLE evopanel_reader IN DATABASE {database} SET search_path = puffloop, pg_catalog;
DO $$ BEGIN
 IF EXISTS (SELECT FROM pg_database WHERE NOT datistemplate AND datname NOT IN ('postgres','{database}')
 AND has_database_privilege('{role}',datname,'CONNECT')) THEN RAISE EXCEPTION 'Tenant database isolation failed'; END IF;
END $$;
""")
sql(database, Path(__file__).with_name("schema.sql").read_text())
sql(database,f"""GRANT USAGE ON SCHEMA puffloop TO {role},evopanel_reader;
GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA puffloop TO {role};
GRANT USAGE ON ALL SEQUENCES IN SCHEMA puffloop TO {role};
GRANT SELECT (id,full_name,provider_email,email,kind,status,deleted,created_at) ON puffloop.users TO evopanel_reader;
GRANT SELECT (id,user_id,last_seen_at,expires_at,revoked_at) ON puffloop.sessions TO evopanel_reader;
GRANT SELECT (user_id,revision,updated_at,payload) ON puffloop.game_saves TO evopanel_reader;
""")
if not sandbox:
    sql("evopanel_local","""INSERT INTO apps(id,label,database_name,resources)
VALUES ('puffloop','Puffloop','puffloop_prod',ARRAY['users','sessions','saves'])
ON CONFLICT (id) DO NOTHING;""")
print("Prepared",database)
