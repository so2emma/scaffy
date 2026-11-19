package com.example.scaffy.controller;

import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.ProjectVersion;
import com.example.scaffy.model.User;
import com.example.scaffy.repository.ProjectRepository;
import com.example.scaffy.repository.ProjectVersionRepository;
import com.example.scaffy.service.migration.MigrationGenerator;
import com.example.scaffy.service.migration.SchemaDiff;
import com.example.scaffy.service.migration.SchemaDiffService;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;

import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Controller for generating incremental database migrations from diagram version diffs.
 * Authenticated endpoints that enforce user ownership of projects.
 */
@RestController
@RequestMapping("/api/migrations")
@RequiredArgsConstructor
public class MigrationController {
    
    private final ProjectVersionRepository versionRepository;
    private final ProjectRepository projectRepository;
    private final SchemaDiffService schemaDiffService;
    private final MigrationGenerator migrationGenerator;
    private final ObjectMapper objectMapper;
    
    /**
     * Generates a migration SQL script between two versions of a project.
     * 
     * @param projectId The project ID (used to verify user ownership)
     * @param oldVersionId The baseline version ID
     * @param newVersionId The target version ID
     * @param auth Authentication context
     * @return Migration SQL script
     */
    @GetMapping("/diff")
    public ResponseEntity<?> generateMigrationDiff(
            @RequestParam UUID projectId,
            @RequestParam UUID oldVersionId,
            @RequestParam UUID newVersionId,
            Authentication auth) {
        
        // Verify user owns this project
        UUID userId = getCurrentUser(auth).getId();
        if (projectRepository.findByIdAndUserId(projectId, userId).isEmpty()) {
            return ResponseEntity.status(403).body(Map.of("error", "Access denied"));
        }
        
        // Fetch versions
        Optional<ProjectVersion> oldVersionOpt = versionRepository.findById(oldVersionId);
        Optional<ProjectVersion> newVersionOpt = versionRepository.findById(newVersionId);
        
        if (oldVersionOpt.isEmpty() || newVersionOpt.isEmpty()) {
            return ResponseEntity.badRequest().body(Map.of("error", "Version not found"));
        }
        
        ProjectVersion oldVersion = oldVersionOpt.get();
        ProjectVersion newVersion = newVersionOpt.get();
        
        // Verify both versions belong to the same project
        if (!oldVersion.getProjectId().equals(projectId) || 
            !newVersion.getProjectId().equals(projectId)) {
            return ResponseEntity.status(403).body(Map.of("error", "Version does not belong to this project"));
        }
        
        try {
            // Parse diagram JSON
            DiagramDto oldDiagram = objectMapper.readValue(oldVersion.getDiagramJson(), DiagramDto.class);
            DiagramDto newDiagram = objectMapper.readValue(newVersion.getDiagramJson(), DiagramDto.class);
            
            // Compute diff
            SchemaDiff diff = schemaDiffService.computeDiff(oldDiagram, newDiagram);
            
            // Generate migration SQL
            int versionNumber = calculateNextMigrationVersion(newDiagram);
            String description = "schema_changes_v" + oldVersion.getVersionNumber() + "_to_v" + newVersion.getVersionNumber();
            String sql = migrationGenerator.generateMigration(diff, versionNumber, description);
            
            // Return response with SQL and metadata
            Map<String, Object> response = new HashMap<>();
            response.put("sql", sql);
            response.put("hasChanges", diff.hasChanges());
            response.put("hasDestructiveChanges", diff.hasDestructiveChanges());
            response.put("oldVersion", oldVersion.getVersionNumber());
            response.put("newVersion", newVersion.getVersionNumber());
            response.put("migrationVersion", versionNumber);
            response.put("filename", "V" + versionNumber + "__" + description + ".sql");
            return ResponseEntity.ok(response);
            
        } catch (Exception e) {
            return ResponseEntity.internalServerError().body(Map.of(
                    "error", "Failed to generate migration: " + e.getMessage()
            ));
        }
    }
    
    /**
     * Analyzes a diff without generating SQL - just returns change counts.
     */
    @GetMapping("/analyze")
    public ResponseEntity<?> analyzeDiff(
            @RequestParam UUID projectId,
            @RequestParam UUID oldVersionId,
            @RequestParam UUID newVersionId,
            Authentication auth) {
        
        UUID userId = getCurrentUser(auth).getId();
        if (projectRepository.findByIdAndUserId(projectId, userId).isEmpty()) {
            return ResponseEntity.status(403).body(Map.of("error", "Access denied"));
        }
        
        Optional<ProjectVersion> oldVersionOpt = versionRepository.findById(oldVersionId);
        Optional<ProjectVersion> newVersionOpt = versionRepository.findById(newVersionId);
        
        if (oldVersionOpt.isEmpty() || newVersionOpt.isEmpty()) {
            return ResponseEntity.badRequest().body(Map.of("error", "Version not found"));
        }
        
        ProjectVersion oldVersion = oldVersionOpt.get();
        ProjectVersion newVersion = newVersionOpt.get();
        
        if (!oldVersion.getProjectId().equals(projectId) || 
            !newVersion.getProjectId().equals(projectId)) {
            return ResponseEntity.status(403).body(Map.of("error", "Version does not belong to this project"));
        }
        
        try {
            DiagramDto oldDiagram = objectMapper.readValue(oldVersion.getDiagramJson(), DiagramDto.class);
            DiagramDto newDiagram = objectMapper.readValue(newVersion.getDiagramJson(), DiagramDto.class);
            
            SchemaDiff diff = schemaDiffService.computeDiff(oldDiagram, newDiagram);
            
            Map<String, Object> response = new HashMap<>();
            response.put("hasChanges", diff.hasChanges());
            response.put("hasDestructiveChanges", diff.hasDestructiveChanges());
            response.put("addedTables", diff.getAddedTables().size());
            response.put("droppedTables", diff.getDroppedTables().size());
            response.put("addedColumns", diff.getAddedColumns().size());
            response.put("droppedColumns", diff.getDroppedColumns().size());
            response.put("modifiedColumns", diff.getModifiedColumns().size());
            response.put("addedConstraints", diff.getAddedConstraints().size());
            response.put("droppedConstraints", diff.getDroppedConstraints().size());
            response.put("addedForeignKeys", diff.getAddedForeignKeys().size());
            response.put("droppedForeignKeys", diff.getDroppedForeignKeys().size());
            return ResponseEntity.ok(response);
            
        } catch (Exception e) {
            return ResponseEntity.internalServerError().body(Map.of(
                    "error", "Failed to analyze diff: " + e.getMessage()
            ));
        }
    }
    
    private User getCurrentUser(Authentication auth) {
        return (User) auth.getPrincipal();
    }
    
    /**
     * Calculates the next migration version number.
     * V1 is always the baseline, authRoles uses V2, so start from V2 or V3.
     */
    private int calculateNextMigrationVersion(DiagramDto diagram) {
        int version = 2; // Start after V1__init.sql
        
        // If authRoles is enabled, V2__auth_tables.sql exists
        if (diagram.isFeatureEnabled("authRoles")) {
            version = 3;
        }
        
        return version;
    }
}
