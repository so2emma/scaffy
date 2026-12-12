package com.example.scaffy.controller;

import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.service.impl.SpringBootCodeGenerator;
import com.example.scaffy.service.regen.ProjectManifest;
import com.example.scaffy.service.regen.RegenerationEngine;
import com.example.scaffy.service.regen.RegenerationResult;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;

import java.util.Map;

/**
 * REST API for safe regeneration: accepts a manifest + diagram, generates the updated project,
 * merges protected regions, and returns the result with per-file action report.
 *
 * <p>Security: Endpoints require authentication. The manifest and files are treated as untrusted
 * client input - we do NOT accept uploaded archives (avoiding zip-slip, zip bomb risks entirely).
 * Instead, we accept a JSON manifest + current file contents directly.
 */
@RestController
@RequestMapping("/api/regeneration")
@RequiredArgsConstructor
public class RegenerationController {

    private final SpringBootCodeGenerator springBootCodeGenerator;
    private final RegenerationEngine regenerationEngine;
    private final ObjectMapper objectMapper;

    /**
     * Safe regeneration endpoint: merges an updated diagram with existing project files.
     *
     * @param request Contains: oldManifest (may be null), currentFiles (current project content), diagram (updated)
     * @return RegenerationResult with merged files and per-file action report
     */
    @PostMapping("/merge")
    @PreAuthorize("isAuthenticated()")
    public ResponseEntity<RegenerationResult> regenerate(@RequestBody RegenerationRequest request) {
        try {
            // Validate input
            if (request.diagram() == null) {
                return ResponseEntity.badRequest().build();
            }
            if (request.currentFiles() == null || request.currentFiles().isEmpty()) {
                return ResponseEntity.badRequest().build();
            }

            // Security: validate file paths to prevent directory traversal
            for (String path : request.currentFiles().keySet()) {
                if (!isValidPath(path)) {
                    return ResponseEntity.status(HttpStatus.BAD_REQUEST).build();
                }
            }

            // Generate fresh project from updated diagram using SpringBootCodeGenerator directly
            Map<String, String> newFiles = springBootCodeGenerator.buildProjectFiles(request.diagram());
            
            // Extract new manifest (should be in .scaffy/manifest.json)
            String manifestJson = newFiles.get(".scaffy/manifest.json");
            if (manifestJson == null) {
                // safeRegeneration feature not enabled in diagram
                return ResponseEntity.status(HttpStatus.BAD_REQUEST).build();
            }
            
            ProjectManifest newManifest = objectMapper.readValue(manifestJson, ProjectManifest.class);
            
            // Perform safe merge
            RegenerationResult result = regenerationEngine.regenerate(
                    request.oldManifest(),
                    request.currentFiles(),
                    newFiles,
                    newManifest
            );

            return ResponseEntity.ok(result);
            
        } catch (Exception e) {
            e.printStackTrace();
            return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR).build();
        }
    }

    /**
     * Validates that a file path is safe (no directory traversal, no absolute paths).
     */
    private boolean isValidPath(String path) {
        if (path == null || path.trim().isEmpty()) {
            return false;
        }
        // Reject absolute paths
        if (path.startsWith("/") || path.contains(":\\")) {
            return false;
        }
        // Reject directory traversal
        if (path.contains("../") || path.contains("..\\")) {
            return false;
        }
        // Reject suspicious patterns
        if (path.contains("\0")) {
            return false;
        }
        return true;
    }

    /**
     * Request body for regeneration.
     */
    public record RegenerationRequest(
            /** Previous manifest (null if first regeneration or lost). */
            ProjectManifest oldManifest,
            /** Current project files, keyed by project-root-relative path. */
            Map<String, String> currentFiles,
            /** Updated diagram. */
            DiagramDto diagram
    ) {}
}
