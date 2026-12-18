package com.example.scaffy.mcp.controller;

import com.example.scaffy.mcp.protocol.McpDomainException;
import com.example.scaffy.mcp.protocol.McpErrorCode;
import com.example.scaffy.mcp.service.McpArtifactService;
import com.example.scaffy.model.User;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;
import java.util.UUID;

/**
 * Browser-authenticated private artifact download endpoint.
 * Requires the normal Scaffy browser session cookie (no MCP bearer token in URL).
 */
@RestController
@RequestMapping("/api/mcp/artifacts")
@RequiredArgsConstructor
public class McpArtifactDownloadController {

    private final McpArtifactService artifactService;

    @GetMapping("/{artifactId}/download")
    public ResponseEntity<?> download(@PathVariable UUID artifactId, Authentication auth) {
        User user = (User) auth.getPrincipal();
        try {
            McpArtifactService.DownloadableArtifact art = artifactService.loadForDownload(artifactId, user.getId());
            return ResponseEntity.ok()
                    .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"" + art.filename() + "\"")
                    .header("X-Content-Type-Options", "nosniff")
                    .header(HttpHeaders.CACHE_CONTROL, "no-store")
                    .header("X-Artifact-SHA256", art.sha256())
                    .contentType(MediaType.APPLICATION_OCTET_STREAM)
                    .body(art.content());
        } catch (McpDomainException ex) {
            HttpStatus status = ex.getCode() == McpErrorCode.EXPIRED ? HttpStatus.GONE : HttpStatus.NOT_FOUND;
            return ResponseEntity.status(status).body(Map.of("code", ex.getCode().name(), "message", ex.getMessage()));
        }
    }
}
