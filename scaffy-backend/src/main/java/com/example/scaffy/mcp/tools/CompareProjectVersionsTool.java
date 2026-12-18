package com.example.scaffy.mcp.tools;

import com.example.scaffy.mcp.protocol.McpDomainException;
import com.example.scaffy.mcp.registry.McpFeatureGate;
import com.example.scaffy.mcp.registry.McpToolExecutionResult;
import com.example.scaffy.mcp.registry.McpToolHandler;
import com.example.scaffy.mcp.security.McpCallerContext;
import com.example.scaffy.mcp.service.McpProjectQueryService;
import com.example.scaffy.mcp.service.McpRevisionHelper;
import com.example.scaffy.model.AttributeDto;
import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.EntityDto;
import com.example.scaffy.model.Project;
import com.example.scaffy.model.ProjectVersion;
import com.example.scaffy.repository.ProjectVersionRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

import java.util.*;
import java.util.stream.Collectors;

@Component
@RequiredArgsConstructor
public class CompareProjectVersionsTool implements McpToolHandler {

    private final McpProjectQueryService projectQueryService;
    private final ProjectVersionRepository versionRepository;
    private final McpRevisionHelper revisionHelper;
    private final ObjectMapper objectMapper;

    @Override
    public String name() { return "compare_project_versions"; }

    @Override
    public String title() { return "Compare Project Versions"; }

    @Override
    public String description() {
        return "Compare two version snapshots of the same owned project, reporting added, changed, and removed entities/attributes and risk warnings.";
    }

    @Override
    public String requiredScope() { return "projects:read"; }

    @Override
    public McpFeatureGate featureGate() { return McpFeatureGate.PROPOSALS; }

    @Override
    public String inputSchemaJson() {
        return """
                {
                  "type": "object",
                  "properties": {
                    "projectId": { "type": "string", "format": "uuid" },
                    "fromVersion": { "type": "integer", "minimum": 1 },
                    "toVersion": { "type": "integer", "minimum": 1 }
                  },
                  "required": ["projectId", "fromVersion", "toVersion"],
                  "additionalProperties": false
                }
                """;
    }

    @Override
    public McpToolExecutionResult execute(McpCallerContext caller, Map<String, Object> arguments) {
        UUID projectId;
        try {
            projectId = UUID.fromString(String.valueOf(arguments.get("projectId")));
        } catch (Exception e) {
            throw McpDomainException.invalidDesign("Invalid projectId UUID.", "projectId");
        }
        int fromVersion = ((Number) arguments.get("fromVersion")).intValue();
        int toVersion = ((Number) arguments.get("toVersion")).intValue();

        // Always verify ownership first before resolving versions
        Project project = projectQueryService.getOwnedProjectReadOnly(caller.userId(), projectId);
        String revision = revisionHelper.revisionOf(project);

        ProjectVersion vFrom = versionRepository.findByProjectIdAndVersionNumber(projectId, fromVersion)
                .orElseThrow(() -> McpDomainException.notFound("Version not found: v" + fromVersion));
        ProjectVersion vTo = versionRepository.findByProjectIdAndVersionNumber(projectId, toVersion)
                .orElseThrow(() -> McpDomainException.notFound("Version not found: v" + toVersion));

        DiagramDto dFrom = parse(vFrom.getDiagramJson());
        DiagramDto dTo = parse(vTo.getDiagramJson());

        Map<String, EntityDto> fromMap = indexEntities(dFrom);
        Map<String, EntityDto> toMap = indexEntities(dTo);

        List<String> addedEntities = new ArrayList<>();
        List<String> removedEntities = new ArrayList<>();
        List<Map<String, Object>> changedEntities = new ArrayList<>();
        List<String> riskWarnings = new ArrayList<>();

        for (String name : toMap.keySet()) {
            if (!fromMap.containsKey(name)) addedEntities.add(name);
        }
        for (String name : fromMap.keySet()) {
            if (!toMap.containsKey(name)) {
                removedEntities.add(name);
                riskWarnings.add("Entity '" + name + "' was removed (destructive schema change).");
            }
        }
        for (Map.Entry<String, EntityDto> entry : toMap.entrySet()) {
            String name = entry.getKey();
            if (!fromMap.containsKey(name)) continue;
            EntityDto before = fromMap.get(name);
            EntityDto after = entry.getValue();
            Map<String, AttributeDto> bAttrs = indexAttrs(before);
            Map<String, AttributeDto> aAttrs = indexAttrs(after);

            List<String> addedAttrs = aAttrs.keySet().stream().filter(k -> !bAttrs.containsKey(k)).toList();
            List<String> removedAttrs = bAttrs.keySet().stream().filter(k -> !aAttrs.containsKey(k)).toList();
            List<String> modifiedAttrs = new ArrayList<>();
            for (String k : aAttrs.keySet()) {
                if (bAttrs.containsKey(k) && !Objects.equals(bAttrs.get(k), aAttrs.get(k))) {
                    modifiedAttrs.add(k);
                }
            }
            if (!addedAttrs.isEmpty() || !removedAttrs.isEmpty() || !modifiedAttrs.isEmpty()) {
                Map<String, Object> diff = new LinkedHashMap<>();
                diff.put("entity", name);
                diff.put("addedAttributes", addedAttrs);
                diff.put("removedAttributes", removedAttrs);
                diff.put("modifiedAttributes", modifiedAttrs);
                changedEntities.add(diff);
                if (!removedAttrs.isEmpty()) {
                    riskWarnings.add("Attributes removed from '" + name + "': " + removedAttrs);
                }
            }
        }

        boolean workflowsChanged = !Objects.equals(vFrom.getWorkflowsJson(), vTo.getWorkflowsJson());

        Map<String, Object> data = new LinkedHashMap<>();
        data.put("projectId", projectId.toString());
        data.put("fromVersion", fromVersion);
        data.put("toVersion", toVersion);
        data.put("addedEntities", addedEntities);
        data.put("removedEntities", removedEntities);
        data.put("changedEntities", changedEntities);
        data.put("workflowsChanged", workflowsChanged);
        data.put("riskWarnings", riskWarnings);

        return McpToolExecutionResult.of(
                "Compared v" + fromVersion + " -> v" + toVersion + ": +" + addedEntities.size()
                        + " / -" + removedEntities.size() + " / ~" + changedEntities.size() + " entities.",
                data,
                revision,
                riskWarnings,
                projectId
        );
    }

    private DiagramDto parse(String json) {
        try {
            return objectMapper.readValue(json, DiagramDto.class);
        } catch (Exception e) {
            throw McpDomainException.unsupportedSnapshot("Version snapshot diagramJson could not be parsed.");
        }
    }

    private Map<String, EntityDto> indexEntities(DiagramDto dto) {
        if (dto == null || dto.getEntities() == null) return Map.of();
        return dto.getEntities().stream()
                .filter(e -> e.getName() != null)
                .collect(Collectors.toMap(EntityDto::getName, e -> e, (a, b) -> a, LinkedHashMap::new));
    }

    private Map<String, AttributeDto> indexAttrs(EntityDto entity) {
        if (entity == null || entity.getAttributes() == null) return Map.of();
        return entity.getAttributes().stream()
                .filter(a -> a.getName() != null)
                .collect(Collectors.toMap(AttributeDto::getName, a -> a, (a, b) -> a, LinkedHashMap::new));
    }
}
