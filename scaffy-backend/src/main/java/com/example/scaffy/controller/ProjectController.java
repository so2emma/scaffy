package com.example.scaffy.controller;

import com.example.scaffy.exception.ProjectRevisionConflictException;
import com.example.scaffy.model.Project;
import com.example.scaffy.model.User;
import com.example.scaffy.model.dto.ProjectSummaryDto;
import com.example.scaffy.model.dto.SaveProjectRequest;
import com.example.scaffy.model.dto.VersionSummaryDto;
import com.example.scaffy.repository.ProjectRepository;
import com.example.scaffy.repository.ProjectVersionRepository;
import com.example.scaffy.service.ProjectService;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Map;
import java.util.UUID;

@RestController
@RequestMapping("/api/projects")
@RequiredArgsConstructor
public class ProjectController {
    private final ProjectRepository projectRepository;
    private final ProjectVersionRepository versionRepository;
    private final ProjectService projectService;

    private User getCurrentUser(Authentication auth) {
        return (User) auth.getPrincipal();
    }

    // GET /api/projects?filter=all|recent|favorites
    @GetMapping
    public ResponseEntity<List<ProjectSummaryDto>> getProjects(
            @RequestParam(defaultValue = "all") String filter,
            Authentication auth) {
        UUID userId = getCurrentUser(auth).getId();
        List<Project> projects = switch (filter) {
            case "recent"    -> projectRepository.findTop5ByUserIdOrderByLastAccessedAtDesc(userId);
            case "favorites" -> projectRepository.findByUserIdAndIsFavoritedTrueOrderByUpdatedAtDesc(userId);
            default          -> projectRepository.findByUserIdOrderByUpdatedAtDesc(userId);
        };
        return ResponseEntity.ok(projects.stream().map(projectService::toSummary).toList());
    }

    // POST /api/projects
    @PostMapping
    public ResponseEntity<ProjectSummaryDto> createProject(
            @Valid @RequestBody SaveProjectRequest req, Authentication auth) {
        UUID userId = getCurrentUser(auth).getId();
        Project project = projectService.createProject(userId, req, "WEB", null);
        return ResponseEntity.ok(projectService.toSummary(project));
    }

    // GET /api/projects/{id}
    @GetMapping("/{id}")
    public ResponseEntity<?> getProject(@PathVariable UUID id, Authentication auth) {
        UUID userId = getCurrentUser(auth).getId();
        return projectService.getProjectAndTouchAccess(userId, id)
                .<ResponseEntity<?>>map(ResponseEntity::ok)
                .orElse(ResponseEntity.notFound().build());
    }

    // PUT /api/projects/{id}
    @PutMapping("/{id}")
    public ResponseEntity<?> updateProject(@PathVariable UUID id,
            @Valid @RequestBody SaveProjectRequest req, Authentication auth) {
        UUID userId = getCurrentUser(auth).getId();
        try {
            return projectService.updateProject(userId, id, req, "WEB", null)
                    .<ResponseEntity<?>>map(p -> ResponseEntity.ok(projectService.toSummary(p)))
                    .orElse(ResponseEntity.notFound().build());
        } catch (ProjectRevisionConflictException ex) {
            return ResponseEntity.status(HttpStatus.CONFLICT).body(Map.of(
                    "error", "REVISION_CONFLICT",
                    "message", ex.getMessage(),
                    "currentRevision", ex.getCurrentRevision()
            ));
        }
    }

    // DELETE /api/projects/{id}
    @DeleteMapping("/{id}")
    public ResponseEntity<?> deleteProject(@PathVariable UUID id, Authentication auth) {
        UUID userId = getCurrentUser(auth).getId();
        return projectRepository.findByIdAndUserId(id, userId)
                .map(p -> { projectRepository.delete(p); return ResponseEntity.noContent().build(); })
                .orElse(ResponseEntity.notFound().build());
    }

    // PATCH /api/projects/{id}/favorite
    @PatchMapping("/{id}/favorite")
    public ResponseEntity<?> toggleFavorite(@PathVariable UUID id, Authentication auth) {
        UUID userId = getCurrentUser(auth).getId();
        return projectRepository.findByIdAndUserId(id, userId)
                .map(p -> {
                    p.setIsFavorited(!p.getIsFavorited());
                    projectRepository.save(p);
                    return ResponseEntity.ok(Map.of("isFavorited", p.getIsFavorited()));
                })
                .orElse(ResponseEntity.notFound().build());
    }

    // GET /api/projects/{id}/versions
    @GetMapping("/{id}/versions")
    public ResponseEntity<?> getVersions(@PathVariable UUID id, Authentication auth) {
        UUID userId = getCurrentUser(auth).getId();
        if (projectRepository.findByIdAndUserId(id, userId).isEmpty())
            return ResponseEntity.notFound().build();
        List<VersionSummaryDto> versions = versionRepository
                .findByProjectIdOrderByVersionNumberDesc(id)
                .stream()
                .map(v -> new VersionSummaryDto(v.getId(), v.getVersionNumber(), v.getNote(), v.getCreatedAt()))
                .toList();
        return ResponseEntity.ok(versions);
    }

    // GET /api/projects/{id}/versions/{versionNumber}
    @GetMapping("/{id}/versions/{versionNumber}")
    public ResponseEntity<?> getVersion(@PathVariable UUID id, @PathVariable Integer versionNumber,
            Authentication auth) {
        UUID userId = getCurrentUser(auth).getId();
        if (projectRepository.findByIdAndUserId(id, userId).isEmpty())
            return ResponseEntity.notFound().build();
        return versionRepository.findByProjectIdAndVersionNumber(id, versionNumber)
                .map(ResponseEntity::ok)
                .orElse(ResponseEntity.notFound().build());
    }

    public ResponseEntity<?> restoreVersion(UUID id, Integer versionNumber, Authentication auth) {
        return restoreVersion(id, versionNumber, null, auth);
    }

    // POST /api/projects/{id}/versions/{versionNumber}/restore
    @PostMapping("/{id}/versions/{versionNumber}/restore")
    public ResponseEntity<?> restoreVersion(
            @PathVariable UUID id,
            @PathVariable Integer versionNumber,
            @RequestParam(required = false) String expectedRevision,
            Authentication auth) {
        UUID userId = getCurrentUser(auth).getId();
        try {
            return projectService.restoreVersion(userId, id, versionNumber, expectedRevision)
                    .<ResponseEntity<?>>map(p -> ResponseEntity.ok(projectService.toSummary(p)))
                    .orElse(ResponseEntity.notFound().build());
        } catch (ProjectRevisionConflictException ex) {
            return ResponseEntity.status(HttpStatus.CONFLICT).body(Map.of(
                    "error", "REVISION_CONFLICT",
                    "message", ex.getMessage(),
                    "currentRevision", ex.getCurrentRevision()
            ));
        }
    }
}