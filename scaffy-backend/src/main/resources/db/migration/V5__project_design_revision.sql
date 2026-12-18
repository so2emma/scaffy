-- Add explicit design revision counter for shared optimistic concurrency control
-- Only incremented on design/workflow/framework/name mutations (never on last_accessed_at or is_favorited)
ALTER TABLE projects ADD COLUMN design_revision BIGINT NOT NULL DEFAULT 1;
