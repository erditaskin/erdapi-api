CREATE ROLE masterland_runtime LOGIN PASSWORD 'erdapi-local-runtime';
REVOKE CONNECT, TEMPORARY ON DATABASE masterland_local FROM PUBLIC;
GRANT CONNECT ON DATABASE masterland_local TO masterland_runtime;
GRANT USAGE ON SCHEMA public TO masterland_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE masterland IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO masterland_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE masterland IN SCHEMA public
    GRANT USAGE ON SEQUENCES TO masterland_runtime;
