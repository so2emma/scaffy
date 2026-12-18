package com.example.scaffy.mcp.controller;

import com.example.scaffy.mcp.config.McpProperties;
import com.example.scaffy.mcp.model.McpChangeRequest;
import com.example.scaffy.mcp.protocol.McpDomainException;
import com.example.scaffy.mcp.protocol.McpErrorCode;
import com.example.scaffy.mcp.service.McpProposalService;
import com.example.scaffy.model.User;
import jakarta.servlet.http.HttpServletRequest;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Browser-only review and decision endpoints for MCP change proposals.
 * Authenticated via Scaffy's normal browser cookie session (never MCP bearer tokens),
 * with Origin verification on state-changing decisions.
 */
@RestController
@RequestMapping("/api/mcp/change-requests")
@RequiredArgsConstructor
public class McpChangeRequestController {

    private final McpProposalService proposalService;
    private final McpProperties properties;

    @GetMapping
    public ResponseEntity<List<Map<String, Object>>> list(
            @RequestParam(required = false) String status,
            Authentication auth) {
        User user = requireBrowserUser(auth);
        List<Map<String, Object>> items = proposalService.listOwnedRequests(user.getId(), status)
                .stream()
                .map(proposalService::toResponseMap)
                .toList();
        return ResponseEntity.ok(items);
    }

    @GetMapping("/{id}")
    public ResponseEntity<?> get(@PathVariable UUID id, Authentication auth) {
        User user = requireBrowserUser(auth);
        try {
            McpChangeRequest req = proposalService.getOwnedRequest(user.getId(), id);
            return ResponseEntity.ok(proposalService.toResponseMap(req));
        } catch (McpDomainException ex) {
            return ResponseEntity.notFound().build();
        }
    }

    @PostMapping("/{id}/approve")
    public ResponseEntity<?> approve(@PathVariable UUID id, Authentication auth, HttpServletRequest httpReq) {
        User user = requireBrowserUser(auth);
        if (!isTrustedBrowserOrigin(httpReq)) {
            return ResponseEntity.status(HttpStatus.FORBIDDEN)
                    .body(Map.of("code", "FORBIDDEN", "message", "Untrusted request origin."));
        }
        try {
            McpChangeRequest applied = proposalService.approveByOwner(user.getId(), id);
            return ResponseEntity.ok(proposalService.toResponseMap(applied));
        } catch (McpDomainException ex) {
            return mapDomainError(ex);
        }
    }

    @PostMapping("/{id}/reject")
    public ResponseEntity<?> reject(@PathVariable UUID id, Authentication auth, HttpServletRequest httpReq) {
        User user = requireBrowserUser(auth);
        if (!isTrustedBrowserOrigin(httpReq)) {
            return ResponseEntity.status(HttpStatus.FORBIDDEN)
                    .body(Map.of("code", "FORBIDDEN", "message", "Untrusted request origin."));
        }
        try {
            McpChangeRequest rejected = proposalService.rejectByOwner(user.getId(), id);
            return ResponseEntity.ok(proposalService.toResponseMap(rejected));
        } catch (McpDomainException ex) {
            return mapDomainError(ex);
        }
    }

    private User requireBrowserUser(Authentication auth) {
        if (auth == null || !(auth.getPrincipal() instanceof User user)) {
            throw McpDomainException.forbidden("Browser session required for proposal decisions.");
        }
        return user;
    }

    private boolean isTrustedBrowserOrigin(HttpServletRequest req) {
        String origin = req.getHeader("Origin");
        if (origin == null || origin.isBlank()) {
            // Same-origin non-browser test clients or direct same-origin fetches without Origin header
            return true;
        }
        return properties.getAllowedOrigins().contains(origin.trim());
    }

    private ResponseEntity<Map<String, Object>> mapDomainError(McpDomainException ex) {
        HttpStatus status = switch (ex.getCode()) {
            case NOT_FOUND -> HttpStatus.NOT_FOUND;
            case REVISION_CONFLICT -> HttpStatus.CONFLICT;
            case EXPIRED -> HttpStatus.GONE;
            case FORBIDDEN -> HttpStatus.FORBIDDEN;
            default -> HttpStatus.BAD_REQUEST;
        };
        return ResponseEntity.status(status).body(Map.of(
                "code", ex.getCode().name(),
                "message", ex.getMessage(),
                "currentRevision", ex.getCurrentRevision() != null ? ex.getCurrentRevision() : ""
        ));
    }
}
