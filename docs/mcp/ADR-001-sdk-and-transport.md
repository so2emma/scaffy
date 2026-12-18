# ADR-001: Scaffy MCP SDK, Transport, Identity, and Revision Strategy

- **Status**: Accepted
- **Date**: 2026-12-13
- **Branch**: `feature/mcp`

## Decision

1. **Java SDK**: Pin `io.modelcontextprotocol.sdk:mcp-bom:1.1.5` using `mcp-core` and `mcp-json-jackson2` (avoiding `mcp-json-jackson3` which targets Jackson 3 / Spring Boot 4). This keeps Spring Boot at `3.3.1` with Java `17` target and avoids any platform upgrade.
2. **Protocol & Transport**: Expose Streamable HTTP at `/mcp` via the official SDK's `HttpServletStreamableServerTransportProvider` registered through a Spring Boot `ServletRegistrationBean` only when `scaffy.mcp.enabled=true` (default `false`). Negotiated MCP protocol revision follows the SDK's Streamable HTTP support (`2025-03-26` / `2025-06-18`).
3. **Identity & Authorization**:
   - Separate ordered `@Order(1)` `SecurityFilterChain` matching `/mcp`, `/.well-known/oauth-protected-resource`, and `/.well-known/oauth-protected-resource/**`.
   - OAuth 2.0 Bearer JWT validation (`spring-boot-starter-oauth2-resource-server`) validating `iss`, `aud` (resource indicator), `exp`, and `scope` / `scp`.
   - Cookie-based `JwtAuthFilter` explicitly skips `/mcp` so browser cookies cannot authenticate MCP calls.
   - Explicit `mcp_identity_links` table mapping `(issuer, subject)` -> `users.id` (never email auto-linking).
   - Separate browser-authenticated endpoints for review/approval and private artifact download (using browser session cookie + CSRF/Origin checks; never copying MCP bearer tokens into URLs).
4. **Revision Scheme**:
   - M1 (pre-Phase 06): opaque tagged SHA-256 snapshot fingerprint (`fp:<16-hex>`) computed over persisted `diagramJson`, `workflowsJson`, `targetFramework`, and `name`.
   - Phase 06+: optimistic-locked integer `design_revision` column on `projects` exposed as opaque string `r<N>` (e.g., `r1`, `r2`), incremented only on design/workflow/framework mutations (never on `lastAccessedAt` or `isFavorited`).
5. **Deployment Topology**: Co-located inside `scaffy-backend` as a thin protocol adapter over shared transactional Spring services (`ProjectService`, `CodeGeneratorService`, `ValidationService`, `TemplateService`). Zero self-HTTP calls.
