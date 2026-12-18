-- MCP external OAuth identity links (explicit issuer+subject -> Scaffy user UUID)
CREATE TABLE mcp_identity_links (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    issuer      VARCHAR(500) NOT NULL,
    subject     VARCHAR(255) NOT NULL,
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at  TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    revoked_at  TIMESTAMP WITH TIME ZONE,
    UNIQUE (issuer, subject)
);

CREATE INDEX idx_mcp_identity_links_user ON mcp_identity_links(user_id);

-- MCP structured audit log (no raw arguments, tokens, schemas, or secrets)
CREATE TABLE mcp_audit_events (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    request_id    VARCHAR(64) NOT NULL,
    occurred_at   TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    actor_user_id UUID,
    client_id     VARCHAR(255),
    action        VARCHAR(120) NOT NULL,
    project_id    UUID,
    outcome_code  VARCHAR(64) NOT NULL,
    elapsed_ms    BIGINT NOT NULL,
    revision      VARCHAR(64)
);

CREATE INDEX idx_mcp_audit_actor_time   ON mcp_audit_events(actor_user_id, occurred_at DESC);
CREATE INDEX idx_mcp_audit_project_time ON mcp_audit_events(project_id, occurred_at DESC);
