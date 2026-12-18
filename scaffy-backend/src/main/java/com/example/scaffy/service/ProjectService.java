package com.example.scaffy.service;

import com.example.scaffy.exception.ProjectRevisionConflictException;
import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.Project;
import com.example.scaffy.model.ProjectVersion;
import com.example.scaffy.model.dto.ProjectSummaryDto;
import com.example.scaffy.model.dto.SaveProjectRequest;
import com.example.scaffy.repository.ProjectRepository;
import com.example.scaffy.repository.ProjectVersionRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.OffsetDateTime;
import java.util.Optional;
import java.util.UUID;

/**
 * Shared transactional application service for Project mutations, revision control, and version snapshots.
 * Used by both REST ProjectController and MCP proposal approval.
 */
@Service
@RequiredArgsConstructor
public class ProjectService {

    public static final int MAX_VERSIONS = 50;

    private final ProjectRepository projectRepository;
    private final ProjectVersionRepository versionRepository;
    private final ObjectMapper objectMapper;
    private final ApplicationEventPublisher eventPublisher;

    public ProjectSummaryDto toSummary(Project p) {
        return new ProjectSummaryDto(
                p.getId(),
                p.getName(),
                p.getDescription(),
                p.getTargetFramework(),
                p.getIsFavorited(),
                p.getEntityCount(),
                p.getRevision(),
                p.getLastAccessedAt(),
                p.getUpdatedAt(),
                p.getCreatedAt()
        );
    }

    @Transactional
    public Project createProject(UUID userId, SaveProjectRequest req, String source, String requestId) {
        int entityCount = req.getEntityCount() != null
                ? req.getEntityCount()
                : deriveEntityCount(req.getDiagramJson());
        String framework = req.getTargetFramework() != null
                ? req.getTargetFramework()
                : deriveFramework(req.getDiagramJson());

        Project project = Project.builder()
                .userId(userId)
                .name(req.getName())
                .description(req.getDescription())
                .diagramJson(req.getDiagramJson())
                .workflowsJson(req.getWorkflowsJson())
                .targetFramework(framework)
                .entityCount(entityCount)
                .designRevision(1L)
                .lastAccessedAt(OffsetDateTime.now())
                .build();
        project = projectRepository.saveAndFlush(project);

        versionRepository.save(ProjectVersion.builder()
                .projectId(project.getId())
                .versionNumber(1)
                .diagramJson(req.getDiagramJson())
                .workflowsJson(req.getWorkflowsJson())
                .note(req.getVersionNote() != null ? req.getVersionNote() : "Initial save")
                .build());

        eventPublisher.publishEvent(new ProjectChangedEvent(
                "evt-" + UUID.randomUUID().toString().substring(0, 12),
                "PROJECT_CREATED",
                project.getId(),
                userId,
                project.getRevision(),
                source != null ? source : "WEB",
                requestId
        ));
        return project;
    }

    @Transactional
    public Optional<Project> getProjectAndTouchAccess(UUID userId, UUID projectId) {
        Optional<Project> opt = projectRepository.findByIdAndUserId(projectId, userId);
        if (opt.isPresent()) {
            OffsetDateTime now = OffsetDateTime.now();
            projectRepository.touchLastAccessedAt(projectId, userId, now);
            opt.get().setLastAccessedAt(now);
        }
        return opt;
    }

    @Transactional
    public Optional<Project> updateProject(
            UUID userId,
            UUID projectId,
            SaveProjectRequest req,
            String source,
            String requestId) {
        Optional<Project> optProject = projectRepository.findByIdAndUserIdForUpdate(projectId, userId);
        if (optProject.isEmpty()) {
            return Optional.empty();
        }
        Project project = optProject.get();

        // Enforce optimistic revision check when caller supplies expectedRevision
        if (req.getExpectedRevision() != null && !req.getExpectedRevision().isBlank()) {
            if (!req.getExpectedRevision().trim().equals(project.getRevision())) {
                throw new ProjectRevisionConflictException(
                        "Project was modified concurrently (expected " + req.getExpectedRevision()
                                + ", current " + project.getRevision() + ").",
                        project.getRevision());
            }
        }

        if (req.getDiagramJson() != null) {
            int nextVersion = versionRepository.findMaxVersionNumberByProjectId(projectId).orElse(0) + 1;
            versionRepository.save(ProjectVersion.builder()
                    .projectId(projectId)
                    .versionNumber(nextVersion)
                    .diagramJson(project.getDiagramJson())
                    .workflowsJson(project.getWorkflowsJson())
                    .note(req.getVersionNote() != null ? req.getVersionNote() : "Auto-save")
                    .build());

            if (versionRepository.countByProjectId(projectId) > MAX_VERSIONS) {
                int minKeep = nextVersion - MAX_VERSIONS + 1;
                versionRepository.deleteByProjectIdAndVersionNumberLessThan(projectId, minKeep);
            }

            project.setDiagramJson(req.getDiagramJson());
        }

        if (Boolean.TRUE.equals(req.getClearWorkflows())) {
            project.setWorkflowsJson(null);
        } else if (req.getWorkflowsJson() != null) {
            project.setWorkflowsJson(req.getWorkflowsJson());
        }

        if (req.getName() != null) project.setName(req.getName());
        if (req.getDescription() != null) project.setDescription(req.getDescription());
        if (req.getTargetFramework() != null) project.setTargetFramework(req.getTargetFramework());
        if (req.getEntityCount() != null) {
            project.setEntityCount(req.getEntityCount());
        } else if (req.getDiagramJson() != null) {
            project.setEntityCount(deriveEntityCount(req.getDiagramJson()));
        }

        long currentRev = project.getDesignRevision() != null ? project.getDesignRevision() : 1L;
        project.setDesignRevision(currentRev + 1L);
        project.setLastAccessedAt(OffsetDateTime.now());

        Project saved = projectRepository.saveAndFlush(project);

        eventPublisher.publishEvent(new ProjectChangedEvent(
                "evt-" + UUID.randomUUID().toString().substring(0, 12),
                "PROJECT_UPDATED",
                saved.getId(),
                userId,
                saved.getRevision(),
                source != null ? source : "WEB",
                requestId
        ));
        return Optional.of(saved);
    }

    @Transactional
    public Optional<Project> restoreVersion(
            UUID userId,
            UUID projectId,
            Integer versionNumber,
            String expectedRevision) {
        Optional<Project> optProject = projectRepository.findByIdAndUserIdForUpdate(projectId, userId);
        if (optProject.isEmpty()) return Optional.empty();

        Project project = optProject.get();
        if (expectedRevision != null && !expectedRevision.isBlank()
                && !expectedRevision.trim().equals(project.getRevision())) {
            throw new ProjectRevisionConflictException(
                    "Project was modified concurrently before restore.",
                    project.getRevision());
        }

        Optional<ProjectVersion> optVersion = versionRepository.findByProjectIdAndVersionNumber(projectId, versionNumber);
        if (optVersion.isEmpty()) return Optional.empty();
        ProjectVersion version = optVersion.get();

        int nextVersion = versionRepository.findMaxVersionNumberByProjectId(projectId).orElse(0) + 1;
        versionRepository.save(ProjectVersion.builder()
                .projectId(projectId)
                .versionNumber(nextVersion)
                .diagramJson(project.getDiagramJson())
                .workflowsJson(project.getWorkflowsJson())
                .note("Before restore to v" + versionNumber)
                .build());

        project.setDiagramJson(version.getDiagramJson());
        project.setWorkflowsJson(version.getWorkflowsJson());
        project.setEntityCount(deriveEntityCount(version.getDiagramJson()));
        String restoredFw = deriveFramework(version.getDiagramJson());
        if (restoredFw != null) {
            project.setTargetFramework(restoredFw);
        }
        long currentRev = project.getDesignRevision() != null ? project.getDesignRevision() : 1L;
        project.setDesignRevision(currentRev + 1L);
        project.setLastAccessedAt(OffsetDateTime.now());

        Project saved = projectRepository.saveAndFlush(project);
        eventPublisher.publishEvent(new ProjectChangedEvent(
                "evt-" + UUID.randomUUID().toString().substring(0, 12),
                "PROJECT_RESTORED",
                saved.getId(),
                userId,
                saved.getRevision(),
                "WEB",
                null
        ));
        return Optional.of(saved);
    }

    private int deriveEntityCount(String diagramJson) {
        if (diagramJson == null || diagramJson.isBlank()) return 0;
        try {
            DiagramDto dto = objectMapper.readValue(diagramJson, DiagramDto.class);
            return dto.getEntities() != null ? dto.getEntities().size() : 0;
        } catch (Exception e) {
            return 0;
        }
    }

    private String deriveFramework(String diagramJson) {
        if (diagramJson == null || diagramJson.isBlank()) return null;
        try {
            DiagramDto dto = objectMapper.readValue(diagramJson, DiagramDto.class);
            return dto.getTargetFramework();
        } catch (Exception e) {
            return null;
        }
    }
}
