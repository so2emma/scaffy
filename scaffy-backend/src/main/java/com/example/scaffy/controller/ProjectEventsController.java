package com.example.scaffy.controller;

import com.example.scaffy.mcp.config.McpProperties;
import com.example.scaffy.model.User;
import com.example.scaffy.repository.ProjectRepository;
import com.example.scaffy.service.ProjectEventStreamService;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.util.UUID;

/**
 * Authenticated, owner-scoped SSE endpoint for browser live project updates.
 * Separate from MCP transport; uses the normal Scaffy browser session cookie.
 */
@RestController
@RequestMapping("/api/projects")
@RequiredArgsConstructor
public class ProjectEventsController {

    private final ProjectRepository projectRepository;
    private final ProjectEventStreamService eventStreamService;
    private final McpProperties mcpProperties;

    @GetMapping(value = "/{id}/events", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public ResponseEntity<SseEmitter> streamProjectEvents(@PathVariable UUID id, Authentication auth) {
        if (!mcpProperties.getFeatures().isSseEnabled()) {
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).build();
        }
        User user = (User) auth.getPrincipal();
        if (projectRepository.findByIdAndUserId(id, user.getId()).isEmpty()) {
            return ResponseEntity.notFound().build();
        }
        return ResponseEntity.ok()
                .header("X-Accel-Buffering", "no")
                .header("Cache-Control", "no-cache")
                .body(eventStreamService.subscribe(id));
    }
}
