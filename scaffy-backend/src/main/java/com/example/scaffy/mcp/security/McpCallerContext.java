package com.example.scaffy.mcp.security;

import java.util.Collections;
import java.util.Set;
import java.util.UUID;

/**
 * Immutable per-request caller identity extracted from the verified OAuth 2.0 Bearer JWT
 * and explicit issuer/subject -> Scaffy user link.
 */
public record McpCallerContext(
        UUID userId,
        String clientId,
        String issuer,
        String subject,
        Set<String> scopes,
        String requestId
) {
    public static final String TRANSPORT_CONTEXT_KEY = "scaffy.mcp.caller";

    public McpCallerContext {
        scopes = scopes == null ? Set.of() : Collections.unmodifiableSet(Set.copyOf(scopes));
    }

    public boolean hasScope(String scope) {
        return scopes.contains(scope);
    }
}
