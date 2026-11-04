// Tests always run against the separate omni_os_test database.
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgres://postgres@127.0.0.1:54329/omni_os_test";
process.env.OS_COMPANY_CONFIG ??= "config/infoshare.json";
for (const k of ["APP_DATABASE_URL", "AGENT_DATABASE_URL", "SYNC_DATABASE_URL"]) delete process.env[k];
