-- Private temporary generated ZIP artifacts for MCP export
CREATE TABLE mcp_artifacts (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_user_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_id       VARCHAR(255) NOT NULL,
    idempotency_key VARCHAR(255) NOT NULL,
    request_hash    VARCHAR(64) NOT NULL,
    project_id      UUID,
    source_revision VARCHAR(64),
    filename        VARCHAR(255) NOT NULL,
    storage_path    VARCHAR(500) NOT NULL,
    sha256          VARCHAR(64) NOT NULL,
    byte_count      BIGINT NOT NULL,
    file_count      INTEGER NOT NULL,
    state           VARCHAR(32) NOT NULL DEFAULT 'READY',
    created_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    expires_at      TIMESTAMP WITH TIME ZONE NOT NULL,
    UNIQUE (owner_user_id, client_id, idempotency_key)
);

CREATE INDEX idx_mcp_artifacts_expires ON mcp_artifacts(expires_at) WHERE state = 'READY';
CREATE INDEX idx_mcp_artifacts_owner   ON mcp_artifacts(owner_user_id, created_at DESC);
