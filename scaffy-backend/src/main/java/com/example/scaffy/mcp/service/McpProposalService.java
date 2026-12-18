package com.example.scaffy.mcp.service;

import com.example.scaffy.exception.ProjectRevisionConflictException;
import com.example.scaffy.mcp.config.McpProperties;
import com.example.scaffy.mcp.model.McpChangeRequest;
import com.example.scaffy.mcp.protocol.McpDomainException;
import com.example.scaffy.mcp.repository.McpChangeRequestRepository;
import com.example.scaffy.mcp.security.McpCallerContext;
import com.example.scaffy.model.*;
import com.example.scaffy.model.dto.SaveProjectRequest;
import com.example.scaffy.repository.ProjectRepository;
import com.example.scaffy.service.ProjectService;
import com.example.scaffy.service.ValidationService;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.time.OffsetDateTime;
import java.util.*;

@Service
@RequiredArgsConstructor
public class McpProposalService {

    private final McpChangeRequestRepository changeRequestRepository;
    private final ProjectRepository projectRepository;
    private final ProjectService projectService;
    private final McpProjectQueryService projectQueryService;
    private final McpProjectProjectionService projectionService;
    private final McpRevisionHelper revisionHelper;
    private final ValidationService validationService;
    private final McpAuditService auditService;
    private final McpMetrics metrics;
    private final McpProperties properties;
    private final ObjectMapper objectMapper;

    @Transactional
    public McpChangeRequest createProposal(
            McpCallerContext caller,
            String idempotencyKey,
            String requestHash,
            String kind,
            UUID targetProjectId,
            String baseRevision,
            String proposedName,
            String proposedFramework,
            Object patchPayload,
            DiagramDto candidateDiagram,
            String candidateWorkflowsJson,
            Map<String, Object> impactSummary) {

        Optional<McpChangeRequest> existingOpt = changeRequestRepository
                .findByOwnerUserIdAndClientIdAndIdempotencyKey(caller.userId(), caller.clientId(), idempotencyKey);
        if (existingOpt.isPresent()) {
            McpChangeRequest existing = existingOpt.get();
            if (!existing.getRequestHash().equals(requestHash)) {
                throw McpDomainException.idempotencyConflict(
                        "Idempotency key '" + idempotencyKey + "' was already used with different proposal arguments.");
            }
            return existing;
        }

        String diagramJson = writeJson(candidateDiagram);
        String patchJson = writeJson(patchPayload);
        String impactJson = writeJson(impactSummary);
        String digest = computeSnapshotDigest(proposedName, proposedFramework, diagramJson, candidateWorkflowsJson);

        OffsetDateTime now = OffsetDateTime.now();
        McpChangeRequest saved = changeRequestRepository.save(McpChangeRequest.builder()
                .ownerUserId(caller.userId())
                .clientId(caller.clientId())
                .idempotencyKey(idempotencyKey)
                .requestHash(requestHash)
                .kind(kind)
                .targetProjectId(targetProjectId)
                .baseRevision(baseRevision)
                .patchSchemaVersion("1.0")
                .patchJson(patchJson)
                .proposedName(proposedName)
                .proposedFramework(proposedFramework)
                .proposedDiagramJson(diagramJson)
                .proposedWorkflowsJson(candidateWorkflowsJson)
                .proposedSnapshotDigest(digest)
                .impactSummaryJson(impactJson)
                .status("PENDING")
                .createdAt(now)
                .expiresAt(now.plusHours(properties.getLimits().getProposalTtlHours()))
                .build());

        metrics.recordOperation("proposal:create:" + kind, "PENDING", 0L);
        return saved;
    }

    @Transactional(readOnly = true)
    public McpChangeRequest getOwnedRequest(UUID ownerUserId, UUID requestId) {
        return changeRequestRepository.findByIdAndOwnerUserId(requestId, ownerUserId)
                .orElseThrow(() -> McpDomainException.notFound("Change request not found."));
    }

    @Transactional(readOnly = true)
    public List<McpChangeRequest> listOwnedRequests(UUID ownerUserId, String status) {
        if (status != null && !status.isBlank()) {
            return changeRequestRepository.findByOwnerUserIdAndStatusOrderByCreatedAtDesc(
                    ownerUserId, status.trim().toUpperCase(Locale.ROOT));
        }
        return changeRequestRepository.findByOwnerUserIdOrderByCreatedAtDesc(ownerUserId);
    }

    @Transactional
    public McpChangeRequest cancelByCaller(McpCallerContext caller, UUID requestId) {
        McpChangeRequest req = changeRequestRepository.findByIdAndOwnerUserIdForUpdate(requestId, caller.userId())
                .orElseThrow(() -> McpDomainException.notFound("Change request not found."));

        if ("CANCELLED".equals(req.getStatus())) {
            return req;
        }
        if (!"PENDING".equals(req.getStatus())) {
            throw McpDomainException.invalidDesign(
                    "Change request is already in terminal state: " + req.getStatus(), "requestId");
        }
        req.setStatus("CANCELLED");
        req.setDecidedAt(OffsetDateTime.now());
        req.setDecisionActorId(caller.userId());
        McpChangeRequest saved = changeRequestRepository.save(req);
        metrics.recordOperation("proposal:cancel", "CANCELLED", 0L);
        return saved;
    }

    /**
     * Browser-only owner rejection.
     */
    @Transactional
    public McpChangeRequest rejectByOwner(UUID ownerUserId, UUID requestId) {
        McpChangeRequest req = changeRequestRepository.findByIdAndOwnerUserIdForUpdate(requestId, ownerUserId)
                .orElseThrow(() -> McpDomainException.notFound("Change request not found."));

        if ("REJECTED".equals(req.getStatus())) {
            return req;
        }
        if (!"PENDING".equals(req.getStatus())) {
            throw McpDomainException.invalidDesign(
                    "Change request cannot be rejected from state: " + req.getStatus(), "requestId");
        }
        req.setStatus("REJECTED");
        req.setDecidedAt(OffsetDateTime.now());
        req.setDecisionActorId(ownerUserId);
        McpChangeRequest saved = changeRequestRepository.save(req);
        auditService.recordInTransaction(
                "web-" + UUID.randomUUID().toString().substring(0, 8),
                ownerUserId, req.getClientId(), "proposal:reject",
                req.getTargetProjectId(), "REJECTED", 0L, req.getBaseRevision());
        metrics.recordOperation("proposal:decision", "REJECTED", 0L);
        return saved;
    }

    /**
     * Browser-only owner approval. Atomically locks the proposal, verifies expiry/digest/revision,
     * applies the exact validated snapshot through ProjectService, and audits in the same transaction.
     */
    @Transactional(noRollbackFor = McpDomainException.class)
    public McpChangeRequest approveByOwner(UUID ownerUserId, UUID requestId) {
        long start = System.nanoTime();
        McpChangeRequest req = changeRequestRepository.findByIdAndOwnerUserIdForUpdate(requestId, ownerUserId)
                .orElseThrow(() -> McpDomainException.notFound("Change request not found."));

        // Idempotent repeat approval returns recorded result
        if ("APPLIED".equals(req.getStatus())) {
            return req;
        }
        if (!"PENDING".equals(req.getStatus())) {
            throw McpDomainException.invalidDesign(
                    "Change request is no longer pending (status=" + req.getStatus() + ").", "requestId");
        }

        OffsetDateTime now = OffsetDateTime.now();
        if (req.getExpiresAt().isBefore(now)) {
            req.setStatus("EXPIRED");
            req.setDecidedAt(now);
            req.setDecisionActorId(ownerUserId);
            changeRequestRepository.saveAndFlush(req);
            throw McpDomainException.expired("Change request has expired. Ask the assistant for a new proposal.");
        }

        // Verify stored snapshot digest integrity
        String recomputedDigest = computeSnapshotDigest(
                req.getProposedName(), req.getProposedFramework(),
                req.getProposedDiagramJson(), req.getProposedWorkflowsJson());
        if (!recomputedDigest.equals(req.getProposedSnapshotDigest())) {
            throw McpDomainException.unsupportedSnapshot("Proposal snapshot digest verification failed.");
        }

        // Revalidate candidate diagram
        DiagramDto candidate;
        try {
            candidate = objectMapper.readValue(req.getProposedDiagramJson(), DiagramDto.class);
        } catch (Exception e) {
            throw McpDomainException.invalidDesign("Proposed diagram JSON is invalid.", "diagram");
        }
        List<ValidationErrorDto> valErrors = validationService.validate(candidate);
        if (!valErrors.isEmpty()) {
            throw McpDomainException.invalidDesign("Proposed design failed validation: " + valErrors.get(0).getMessage(),
                    valErrors.get(0).getProperty());
        }
        projectionService.validateFrameworkFeatures(candidate);

        Project resultingProject;
        if ("CREATE_PROJECT".equals(req.getKind())) {
            SaveProjectRequest saveReq = new SaveProjectRequest();
            saveReq.setName(req.getProposedName() != null ? req.getProposedName() : candidate.getProjectName());
            saveReq.setDescription("Created via approved MCP proposal " + req.getId());
            saveReq.setDiagramJson(req.getProposedDiagramJson());
            saveReq.setWorkflowsJson(req.getProposedWorkflowsJson());
            saveReq.setTargetFramework(req.getProposedFramework() != null ? req.getProposedFramework() : candidate.getTargetFramework());
            saveReq.setEntityCount(candidate.getEntities() != null ? candidate.getEntities().size() : 0);
            saveReq.setVersionNote("Created via MCP proposal " + req.getId());

            resultingProject = projectService.createProject(ownerUserId, saveReq, "MCP", req.getId().toString());
        } else {
            Optional<Project> currentOpt = projectRepository.findByIdAndUserId(req.getTargetProjectId(), ownerUserId);
            if (currentOpt.isEmpty()) {
                req.setStatus("STALE");
                req.setDecidedAt(now);
                req.setDecisionActorId(ownerUserId);
                changeRequestRepository.saveAndFlush(req);
                throw McpDomainException.notFound("Target project no longer exists.");
            }
            Project current = currentOpt.get();
            if (!Objects.equals(req.getBaseRevision(), current.getRevision())) {
                req.setStatus("STALE");
                req.setDecidedAt(now);
                req.setDecisionActorId(ownerUserId);
                changeRequestRepository.saveAndFlush(req);
                throw McpDomainException.revisionConflict(
                        "Target project changed since this proposal was created (expected " + req.getBaseRevision()
                                + ", current " + current.getRevision() + ").",
                        current.getRevision());
            }

            SaveProjectRequest saveReq = new SaveProjectRequest();
            saveReq.setName(current.getName());
            saveReq.setDiagramJson(req.getProposedDiagramJson());
            if (req.getProposedWorkflowsJson() != null) {
                saveReq.setWorkflowsJson(req.getProposedWorkflowsJson());
            }
            saveReq.setTargetFramework(candidate.getTargetFramework());
            saveReq.setEntityCount(candidate.getEntities() != null ? candidate.getEntities().size() : 0);
            saveReq.setExpectedRevision(req.getBaseRevision());
            saveReq.setVersionNote("Approved MCP proposal " + req.getId());

            try {
                resultingProject = projectService.updateProject(
                                ownerUserId, req.getTargetProjectId(), saveReq, "MCP", req.getId().toString())
                        .orElseThrow(() -> McpDomainException.notFound("Target project not found."));
            } catch (ProjectRevisionConflictException conflict) {
                req.setStatus("STALE");
                req.setDecidedAt(now);
                req.setDecisionActorId(ownerUserId);
                changeRequestRepository.saveAndFlush(req);
                throw McpDomainException.revisionConflict(conflict.getMessage(), conflict.getCurrentRevision());
            }
        }

        req.setStatus("APPLIED");
        req.setDecidedAt(now);
        req.setDecisionActorId(ownerUserId);
        req.setResultProjectId(resultingProject.getId());
        req.setResultRevision(resultingProject.getRevision());
        McpChangeRequest saved = changeRequestRepository.save(req);

        long elapsedMs = (System.nanoTime() - start) / 1_000_000L;
        auditService.recordInTransaction(
                "web-" + UUID.randomUUID().toString().substring(0, 8),
                ownerUserId, req.getClientId(), "proposal:approve:" + req.getKind(),
                resultingProject.getId(), "APPLIED", elapsedMs, resultingProject.getRevision());
        metrics.recordOperation("proposal:decision", "APPLIED", elapsedMs);
        return saved;
    }

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void markTerminalStatus(UUID requestId, String status, UUID actorId) {
        changeRequestRepository.findById(requestId).ifPresent(r -> {
            if ("PENDING".equals(r.getStatus())) {
                r.setStatus(status);
                r.setDecidedAt(OffsetDateTime.now());
                r.setDecisionActorId(actorId);
                changeRequestRepository.save(r);
            }
        });
    }

    public Map<String, Object> toResponseMap(McpChangeRequest req) {
        Map<String, Object> map = new LinkedHashMap<>();
        map.put("requestId", req.getId().toString());
        map.put("kind", req.getKind());
        map.put("status", req.getStatus());
        map.put("clientId", req.getClientId());
        if (req.getTargetProjectId() != null) map.put("projectId", req.getTargetProjectId().toString());
        if (req.getBaseRevision() != null) map.put("baseRevision", req.getBaseRevision());
        if (req.getProposedName() != null) map.put("proposedName", req.getProposedName());
        if (req.getProposedFramework() != null) map.put("proposedFramework", req.getProposedFramework());
        map.put("reviewUrl", buildReviewUrl(req.getId()));
        map.put("expiresAt", McpProjectQueryService.formatIso(req.getExpiresAt()));
        map.put("createdAt", McpProjectQueryService.formatIso(req.getCreatedAt()));
        if (req.getDecidedAt() != null) map.put("decidedAt", McpProjectQueryService.formatIso(req.getDecidedAt()));
        if (req.getResultProjectId() != null) map.put("resultProjectId", req.getResultProjectId().toString());
        if (req.getResultRevision() != null) map.put("resultRevision", req.getResultRevision());
        try {
            map.put("impact", objectMapper.readValue(req.getImpactSummaryJson(), Object.class));
        } catch (Exception ignored) {
            map.put("impact", Map.of());
        }
        return map;
    }

    public String buildReviewUrl(UUID requestId) {
        String base = properties.getFrontendBaseUri();
        if (base.endsWith("/")) base = base.substring(0, base.length() - 1);
        return base + "/review/" + requestId;
    }

    public String computeSnapshotDigest(String name, String framework, String diagramJson, String workflowsJson) {
        return revisionHelper.sha256Hex(
                (name != null ? name : "") + "|"
                        + (framework != null ? framework : "") + "|"
                        + (diagramJson != null ? diagramJson : "") + "|"
                        + (workflowsJson != null ? workflowsJson : "")
        );
    }

    private String writeJson(Object obj) {
        try {
            return objectMapper.writeValueAsString(obj);
        } catch (Exception e) {
            throw new IllegalStateException("Failed to serialize proposal payload", e);
        }
    }
}
