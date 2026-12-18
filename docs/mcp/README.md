# Scaffy MCP Server

Scaffy exposes an opt-in **Model Context Protocol (MCP)** server over **Streamable HTTP** at `/mcp`, co-located inside `scaffy-backend` (`io.modelcontextprotocol.sdk:mcp-bom:1.1.5`, Jackson 2 binding, negotiated protocol revision `2025-11-25` / `2025-03-26`).

MCP is **disabled by default** (`scaffy.mcp.enabled=false`).

## Architecture & Security

- **Transport**: Streamable HTTP at `/mcp` via `HttpServletStreamableServerTransportProvider`.
- **Protected Resource Metadata**: `GET /.well-known/oauth-protected-resource` (RFC 9728).
- **Authentication**: Separate `@Order(1)` Spring Security filter chain validating OAuth 2.0 Bearer JWTs (`iss`, `aud`, `exp`). Browser cookies (`scaffy_token`) are explicitly excluded from `/mcp`.
- **Account Linking**: `(issuer, subject)` must be explicitly linked to a Scaffy user UUID in `mcp_identity_links` via `/api/mcp/identity-links` (never auto-linked by email). Revoking a link immediately blocks subsequent MCP calls.
- **Human-in-the-Loop Writes**: No MCP tool mutates a saved project directly or approves its own proposals. Proposals (`propose_project`, `propose_schema_changes`, `propose_workflow_changes`) create pending records reviewed and approved exclusively in the browser at `/review/{requestId}`.
- **Private Artifact Downloads**: `generate_project` stores ZIP archives in private temp storage and returns a browser-authenticated download URL (`/api/mcp/artifacts/{id}/download`) without embedding MCP tokens in URLs.

## Tool Reference (22 Tools)

### M1 — Read-only Catalogue & Projects
| Tool | Required Scope(s) | Purpose |
|---|---|---|
| `list_frameworks` | `catalogue:read` | List target frameworks, languages, and visual workflow support |
| `get_framework_features` | `catalogue:read` | Inspect feature flags and workflow limitations for a framework |
| `list_templates` | `catalogue:read` | Paginated built-in starter template metadata |
| `get_template` | `catalogue:read` | Sanitised diagram and metadata for a template |
| `list_projects` | `projects:read` | Owner-filtered paginated project summaries |
| `get_project` | `projects:read` (+ optional `services:read`) | Project overview, revision, entity names, warnings |
| `get_schema` | `projects:read` | Paginated entity definitions, attributes, and bidirectional edges |
| `list_services` | `services:read` + `projects:read` | Redacted service/operation summaries for a pinned revision |

Resources: `scaffy://frameworks`, `scaffy://projects/{projectId}`, `scaffy://projects/{projectId}/schema`.  
Prompts: `review_schema`, `explain_project`.

### M2 — Validation, Preview & Export
| Tool | Required Scope(s) | Purpose |
|---|---|---|
| `validate_schema` | `schema:validate` | Validate a project revision, template, or inline schema |
| `preview_code` | `code:preview` | Manifest listing or bounded UTF-8 file excerpt |
| `generate_project` | `code:generate` | Idempotent bounded ZIP generation to private temp storage |

### M3 — Proposals & Version History
| Tool | Required Scope(s) | Purpose |
|---|---|---|
| `propose_project` | `projects:propose` | Create pending project proposal from template or inline schema |
| `propose_schema_changes` | `schema:propose` + `projects:read` | Batch `addEntity`, `addAttribute`, `addRelationship`, `setFeature` |
| `get_change_request` | `proposals:read` | Check proposal status, diff impact, and result |
| `cancel_change_request` | `proposals:cancel` | Cancel caller's pending proposal |
| `list_project_versions` | `projects:read` | List saved version snapshots |
| `compare_project_versions` | `projects:read` | Structural diff and risk warnings between two versions |

### M4 — Service Workflows & Deterministic Simulation
| Tool | Required Scope(s) | Purpose |
|---|---|---|
| `list_step_types` | `catalogue:read` | Versioned catalogue of 25 workflow step types and output handles |
| `get_workflow` | `services:read` + `projects:read` | Redacted workflow graph for a pinned revision |
| `validate_workflow` | `services:read` + `projects:read` | Reachability, cycle, handle, and entity/state-machine checks |
| `propose_workflow_changes` | `services:propose` + `projects:read` | Reviewed `addService`, `addOperation`, `addStep`, `connectSteps`, `updateStepConfig` |
| `simulate_workflow` | `workflows:simulate` + `services:read` + `projects:read` | Pure, bounded, side-effect-free simulation against `sampleData` & `stubs` |

## Operations & Rollback

- **Disable MCP completely**: Set `SCAFFY_MCP_ENABLED=false` and restart. Existing REST and browser flows remain unaffected.
- **Disable individual tiers**: Toggle `scaffy.mcp.features.workflows-enabled=false`, `proposals-enabled=false`, `generation-enabled=false`, or `sse-enabled=false` independently.
- **Revoke a user/client**: `DELETE /api/mcp/identity-links/{id}` (takes immediate effect).
- **Purge expired artifacts**: Runs automatically every 60s, or on-demand via `POST /api/mcp/admin/artifacts/purge` (admin).
- **Metrics**: `GET /api/mcp/admin/metrics` (admin, low-cardinality labels only).
- **Reverse Proxy / SSE**: Disable proxy buffering (`X-Accel-Buffering: no`) for `/mcp` and `/api/projects/{id}/events`, set read timeout >= 600s, and enforce request body limit >= 1 MiB.
- **Migrations**: Flyway V3 (`mcp_identity_links`, `mcp_audit_events`), V4 (`mcp_artifacts`), V5 (`projects.design_revision`), V6 (`mcp_change_requests`). All migrations are additive; rollback never drops accepted designs or audit records.

## Fresh Checkout Verification Commands

```sh
# Backend full verification (with disposable PostgreSQL 16)
(cd scaffy-backend && SPRING_DATASOURCE_URL=jdbc:postgresql://127.0.0.1:5439/scaffy_test \
  SPRING_DATASOURCE_USERNAME=scaffy_test SPRING_DATASOURCE_PASSWORD=scaffy_test_pw mvn verify)

# Frontend lint and production build
(cd scaffy-frontend && npm run lint && npm run build)
```
