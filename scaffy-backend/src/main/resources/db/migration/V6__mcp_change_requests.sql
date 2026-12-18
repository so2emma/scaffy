-- Durable change proposals created by MCP tools and approved exclusively in the Scaffy web UI
CREATE TABLE mcp_change_requests (
    id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_user_id            UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_id                VARCHAR(255) NOT NULL,
    idempotency_key          VARCHAR(255) NOT NULL,
    request_hash             VARCHAR(64) NOT NULL,
    kind                     VARCHAR(32) NOT NULL,
    target_project_id        UUID,
    base_revision            VARCHAR(64),
    patch_schema_version     VARCHAR(16) NOT NULL DEFAULT '1.0',
    patch_json               TEXT NOT NULL,
    proposed_name            VARCHAR(255),
    proposed_framework       VARCHAR(64),
    proposed_diagram_json    TEXT NOT NULL,
    proposed_workflows_json  TEXT,
    proposed_snapshot_digest VARCHAR(64) NOT NULL,
    impact_summary_json      TEXT NOT NULL,
    status                   VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    expires_at               TIMESTAMP WITH TIME ZONE NOT NULL,
    created_at               TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    decided_at               TIMESTAMP WITH TIME ZONE,
    decision_actor_id        UUID,
    result_project_id        UUID,
    result_revision          VARCHAR(64),
    UNIQUE (owner_user_id, client_id, idempotency_key)
);

CREATE INDEX idx_mcp_change_requests_owner_status ON mcp_change_requests(owner_user_id, status, created_at DESC);
CREATE INDEX idx_mcp_change_requests_project      ON mcp_change_requests(target_project_id, created_at DESC);
