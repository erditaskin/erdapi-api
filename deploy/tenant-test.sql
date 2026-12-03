SELECT 'CREATE ROLE tenant_test_owner LOGIN PASSWORD ''erdapi-test-owner'''
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'tenant_test_owner')
\gexec
SELECT 'CREATE ROLE tenant_test_runtime LOGIN PASSWORD ''erdapi-test-runtime'''
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'tenant_test_runtime')
\gexec
SELECT 'CREATE DATABASE tenant_test_local OWNER tenant_test_owner'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'tenant_test_local')
\gexec

\connect tenant_test_local

REVOKE CONNECT, TEMPORARY ON DATABASE tenant_test_local FROM PUBLIC;
GRANT CONNECT ON DATABASE tenant_test_local TO tenant_test_runtime;
GRANT USAGE ON SCHEMA public TO tenant_test_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE tenant_test_owner IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO tenant_test_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE tenant_test_owner IN SCHEMA public
    GRANT USAGE ON SEQUENCES TO tenant_test_runtime;
