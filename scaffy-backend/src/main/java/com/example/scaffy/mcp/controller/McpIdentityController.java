package com.example.scaffy.mcp.controller;

import com.example.scaffy.mcp.model.McpIdentityLink;
import com.example.scaffy.mcp.service.McpIdentityService;
import com.example.scaffy.model.User;
import lombok.Data;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Browser-authenticated endpoints for managing external OAuth identity links for MCP.
 */
@RestController
@RequestMapping("/api/mcp/identity-links")
@RequiredArgsConstructor
public class McpIdentityController {

    private final McpIdentityService identityService;

    @GetMapping
    public ResponseEntity<List<McpIdentityLink>> listLinks(Authentication auth) {
        User user = (User) auth.getPrincipal();
        return ResponseEntity.ok(identityService.listLinksForUser(user.getId()));
    }

    @PostMapping
    public ResponseEntity<?> createLink(@RequestBody LinkRequest req, Authentication auth) {
        if (req.getIssuer() == null || req.getIssuer().isBlank()
                || req.getSubject() == null || req.getSubject().isBlank()) {
            return ResponseEntity.badRequest().body(Map.of("error", "issuer and subject are required"));
        }
        User user = (User) auth.getPrincipal();
        try {
            McpIdentityLink link = identityService.linkIdentity(
                    user.getId(), req.getIssuer().trim(), req.getSubject().trim());
            return ResponseEntity.ok(link);
        } catch (IllegalStateException ex) {
            return ResponseEntity.status(409).body(Map.of("error", ex.getMessage()));
        }
    }

    @DeleteMapping("/{id}")
    public ResponseEntity<?> revokeLink(@PathVariable UUID id, Authentication auth) {
        User user = (User) auth.getPrincipal();
        boolean revoked = identityService.revokeLink(user.getId(), id);
        return revoked ? ResponseEntity.noContent().build() : ResponseEntity.notFound().build();
    }

    @Data
    public static class LinkRequest {
        private String issuer;
        private String subject;
    }
}
