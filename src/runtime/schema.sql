-- Keep routing and fencing columns in sync with each serialized task. No
-- history scan or JSON decoding is needed to find the next eligible board.
CREATE TABLE IF NOT EXISTS factory_tasks (
    data TEXT NOT NULL,
    request_key TEXT,
    lease_until INTEGER,
    id TEXT AS (json_extract(data, '$.id')) STORED NOT NULL UNIQUE,
    workspace TEXT AS (json_extract(data, '$.workspace')) STORED NOT NULL,
    board TEXT AS (json_extract(data, '$.board')) STORED NOT NULL,
    agent TEXT AS (json_extract(data, '$.agent')) STORED NOT NULL,
    status TEXT AS (json_extract(data, '$.status')) STORED NOT NULL,
    version INTEGER AS (json_extract(data, '$.version')) STORED NOT NULL,
    UNIQUE (workspace, request_key),
    CHECK ((status = 'running') = (lease_until IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS queued_tasks
    ON factory_tasks(workspace, board, agent) WHERE status = 'queued';
CREATE UNIQUE INDEX IF NOT EXISTS running_agents
    ON factory_tasks(workspace, agent) WHERE status = 'running';

CREATE TABLE IF NOT EXISTS paused_workspaces (workspace TEXT NOT NULL PRIMARY KEY);

CREATE TABLE IF NOT EXISTS factory_task_migrations (name TEXT PRIMARY KEY);

-- Settings that every process using this database must follow.
CREATE TABLE IF NOT EXISTS factory_settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
