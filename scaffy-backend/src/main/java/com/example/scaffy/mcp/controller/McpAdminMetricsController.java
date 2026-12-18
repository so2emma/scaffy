package com.example.scaffy.mcp.controller;

import com.example.scaffy.mcp.service.McpArtifactService;
import com.example.scaffy.mcp.service.McpMetrics;
import com.example.scaffy.model.User;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

/**
 * Admin-only operational observability and maintenance endpoints for Scaffy MCP.
 * Metric labels never include usernames, project IDs, or tool arguments.
 */
@RestController
@RequestMapping("/api/mcp/admin")
@RequiredArgsConstructor
public class McpAdminMetricsController {

    private final McpMetrics metrics;
    private final McpArtifactService artifactService;

    @GetMapping("/metrics")
    public ResponseEntity<?> getMetrics(Authentication auth) {
        if (!isAdmin(auth)) {
            return ResponseEntity.status(HttpStatus.FORBIDDEN).body(Map.of("error", "Admin role required"));
        }
        return ResponseEntity.ok(metrics.snapshot());
    }

    @PostMapping("/artifacts/purge")
    public ResponseEntity<?> purgeArtifacts(Authentication auth) {
        if (!isAdmin(auth)) {
            return ResponseEntity.status(HttpStatus.FORBIDDEN).body(Map.of("error", "Admin role required"));
        }
        int purged = artifactService.purgeExpiredArtifacts();
        return ResponseEntity.ok(Map.of("purged", purged));
    }

    private boolean isAdmin(Authentication auth) {
        return auth != null
                && auth.getPrincipal() instanceof User u
                && "ADMIN".equalsIgnoreCase(u.getRole());
    }
}
