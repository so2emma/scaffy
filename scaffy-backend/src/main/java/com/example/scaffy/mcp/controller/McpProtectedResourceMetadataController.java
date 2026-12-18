package com.example.scaffy.mcp.controller;

import com.example.scaffy.mcp.config.McpProperties;
import lombok.RequiredArgsConstructor;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * RFC 9728 OAuth 2.0 Protected Resource Metadata endpoint for MCP clients.
 */
@RestController
@RequiredArgsConstructor
@ConditionalOnProperty(prefix = "scaffy.mcp", name = "enabled", havingValue = "true")
public class McpProtectedResourceMetadataController {

    private final McpProperties properties;

    @GetMapping(
            value = {"/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"},
            produces = MediaType.APPLICATION_JSON_VALUE
    )
    public ResponseEntity<Map<String, Object>> metadata() {
        String resource = properties.getOauth().getAudience();
        if (resource == null || resource.isBlank()) {
            String base = properties.getPublicBaseUri();
            if (base.endsWith("/")) base = base.substring(0, base.length() - 1);
            resource = base + properties.getEndpoint();
        }
        List<String> authServers = properties.getOauth().getAuthorizationServers();
        if (authServers == null || authServers.isEmpty()) {
            authServers = List.of(properties.getOauth().getIssuer());
        }

        Map<String, Object> body = new LinkedHashMap<>();
        body.put("resource", resource);
        body.put("authorization_servers", authServers);
        body.put("bearer_methods_supported", List.of("header"));
        body.put("scopes_supported", properties.getOauth().getScopesSupported());
        return ResponseEntity.ok(body);
    }
}
