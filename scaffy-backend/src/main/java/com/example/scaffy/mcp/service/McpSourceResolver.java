package com.example.scaffy.mcp.service;

import com.example.scaffy.mcp.protocol.McpDomainException;
import com.example.scaffy.mcp.security.McpCallerContext;
import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.Project;
import com.example.scaffy.service.TemplateService;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Resolves the CONTRACT.md `source` discriminated union:
 * - {kind: "project", projectId, revision}
 * - {kind: "template", templateId, targetFramework}
 * - {kind: "inline", diagram}
 * Always returns a fresh copy of DiagramDto so generators/validators never mutate shared state.
 */
@Service
@RequiredArgsConstructor
public class McpSourceResolver {

    public record ResolvedSource(
            String kind,
            UUID projectId,
            String revision,
            DiagramDto diagram,
            List<String> warnings
    ) {}

    private final McpPolicyService policyService;
    private final McpProjectQueryService projectQueryService;
    private final McpProjectProjectionService projectionService;
    private final McpRevisionHelper revisionHelper;
    private final TemplateService templateService;
    private final ObjectMapper objectMapper;

    @SuppressWarnings("unchecked")
    public ResolvedSource resolve(McpCallerContext caller, Map<String, Object> sourceMap, boolean schemaOnly) {
        if (sourceMap == null || sourceMap.get("kind") == null) {
            throw McpDomainException.invalidDesign("source.kind is required.", "source.kind");
        }
        String kind = String.valueOf(sourceMap.get("kind")).trim();
        return switch (kind) {
            case "project" -> resolveProject(caller, sourceMap, schemaOnly);
            case "template" -> resolveTemplate(sourceMap);
            case "inline" -> resolveInline(sourceMap);
            default -> throw McpDomainException.invalidDesign("Unsupported source.kind: " + kind, "source.kind");
        };
    }

    private ResolvedSource resolveProject(McpCallerContext caller, Map<String, Object> sourceMap, boolean schemaOnly) {
        policyService.requireScope(caller, "projects:read");
        UUID projectId;
        try {
            projectId = UUID.fromString(String.valueOf(sourceMap.get("projectId")));
        } catch (Exception e) {
            throw McpDomainException.invalidDesign("Invalid source.projectId UUID.", "source.projectId");
        }
        String expectedRev = sourceMap.get("revision") != null ? String.valueOf(sourceMap.get("revision")).trim() : "";
        if (expectedRev.isBlank()) {
            throw McpDomainException.invalidDesign("source.revision is required for saved project sources.", "source.revision");
        }

        Project project = projectQueryService.getOwnedProjectReadOnly(caller.userId(), projectId);
        String currentRev = revisionHelper.revisionOf(project);
        if (!expectedRev.equals(currentRev)) {
            throw McpDomainException.revisionConflict(
                    "Project revision mismatch. Reload the project and retry with the current revision.",
                    currentRev);
        }

        McpProjectProjectionService.ProjectionResult proj = projectionService.project(project, schemaOnly);
        return new ResolvedSource("project", projectId, currentRev, proj.diagram(), proj.warnings());
    }

    private ResolvedSource resolveTemplate(Map<String, Object> sourceMap) {
        String templateId = sourceMap.get("templateId") != null ? String.valueOf(sourceMap.get("templateId")).trim() : "";
        String targetFramework = sourceMap.get("targetFramework") != null ? String.valueOf(sourceMap.get("targetFramework")).trim() : "SPRING_BOOT";
        DiagramDto template = templateService.getTemplateDiagram(templateId);
        if (template == null) {
            throw McpDomainException.notFound("Template not found: " + templateId);
        }
        DiagramDto copy = deepCopy(template);
        copy.setTargetFramework(targetFramework);
        projectionService.validateFrameworkFeatures(copy);
        return new ResolvedSource("template", null, null, copy, List.of());
    }

    private ResolvedSource resolveInline(Map<String, Object> sourceMap) {
        Object rawDiagram = sourceMap.get("diagram");
        if (!(rawDiagram instanceof Map<?, ?>)) {
            throw McpDomainException.invalidDesign("source.diagram must be an object.", "source.diagram");
        }
        DiagramDto dto;
        try {
            dto = objectMapper.convertValue(rawDiagram, DiagramDto.class);
        } catch (Exception e) {
            throw McpDomainException.invalidDesign("Invalid inline diagram structure: " + e.getMessage(), "source.diagram");
        }
        if (dto.getTargetFramework() == null || dto.getTargetFramework().isBlank()) {
            dto.setTargetFramework("SPRING_BOOT");
        }
        if (dto.getEntities() == null) dto.setEntities(new ArrayList<>());
        if (dto.getRelationships() == null) dto.setRelationships(new ArrayList<>());
        // Inline source is restricted to schema data + allowlisted features (never arbitrary services/workflowIntegration)
        dto.setServices(null);
        dto.setStateMachines(null);
        dto.setWorkflowIntegration(null);
        projectionService.validateFrameworkFeatures(dto);
        return new ResolvedSource("inline", null, null, dto, List.of());
    }

    public DiagramDto deepCopy(DiagramDto original) {
        try {
            return objectMapper.readValue(objectMapper.writeValueAsBytes(original), DiagramDto.class);
        } catch (Exception e) {
            throw new IllegalStateException("Failed to deep-copy DiagramDto", e);
        }
    }
}
