package com.example.scaffy.mcp.transport;

import io.modelcontextprotocol.server.transport.ServerTransportSecurityException;
import io.modelcontextprotocol.server.transport.ServerTransportSecurityValidator;

import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * Validates HTTP Origin headers against an explicit allowlist.
 * Native MCP clients that omit the Origin header are allowed; browser clients must match an allowed origin.
 */
public class McpOriginSecurityValidator implements ServerTransportSecurityValidator {

    private final Set<String> allowedOrigins;

    public McpOriginSecurityValidator(List<String> allowedOrigins) {
        this.allowedOrigins = allowedOrigins == null
                ? Set.of()
                : allowedOrigins.stream()
                        .filter(o -> o != null && !o.isBlank())
                        .map(String::trim)
                        .collect(Collectors.toUnmodifiableSet());
    }

    @Override
    public void validateHeaders(Map<String, List<String>> headers) throws ServerTransportSecurityException {
        if (headers == null) {
            return;
        }
        for (Map.Entry<String, List<String>> entry : headers.entrySet()) {
            if ("origin".equalsIgnoreCase(entry.getKey()) && entry.getValue() != null) {
                for (String origin : entry.getValue()) {
                    if (origin != null && !origin.isBlank() && !allowedOrigins.contains(origin.trim())) {
                        throw new ServerTransportSecurityException(403, "Origin not allowed");
                    }
                }
            }
        }
    }
}
