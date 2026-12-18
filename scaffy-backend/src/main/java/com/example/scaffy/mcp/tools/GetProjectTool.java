package com.example.scaffy.mcp.tools;

import com.example.scaffy.mcp.protocol.McpDomainException;
import com.example.scaffy.mcp.registry.McpFeatureGate;
import com.example.scaffy.mcp.registry.McpToolExecutionResult;
import com.example.scaffy.mcp.registry.McpToolHandler;
import com.example.scaffy.mcp.security.McpCallerContext;
import com.example.scaffy.mcp.service.McpProjectQueryService;
import com.example.scaffy.mcp.service.McpRevisionHelper;
import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.EntityDto;
import com.example.scaffy.model.Project;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

import java.util.*;

@Component
@RequiredArgsConstructor
public class GetProjectTool implements McpToolHandler {

    private final McpProjectQueryService projectQueryService;
    private final McpRevisionHelper revisionHelper;

    @Override
    public String name() { return "get_project"; }

    @Override
    public String title() { return "Get Project Overview"; }

    @Override
    public String description() {
        return "Get metadata, revision, entity names, enabled features, and optional services summary (when authorised with services:read) for a saved project.";
    }

    @Override
    public String requiredScope() { return "projects:read"; }

    @Override
    public McpFeatureGate featureGate() { return McpFeatureGate.READS; }

    @Override
    public String inputSchemaJson() {
        return """
                {
                  "type": "object",
                  "properties": {
                    "projectId": {
                      "type": "string",
                      "format": "uuid",
                      "description": "UUID of the saved project."
                    }
                  },
                  "required": ["projectId"],
                  "additionalProperties": false
                }
                """;
    }

    @Override
    public McpToolExecutionResult execute(McpCallerContext caller, Map<String, Object> arguments) {
        UUID projectId = parseUuid(arguments.get("projectId"));
        Project project = projectQueryService.getOwnedProjectReadOnly(caller.userId(), projectId);
        String revision = revisionHelper.revisionOf(project);

        DiagramDto diagram = projectQueryService.parseDiagramSafely(project);
        McpProjectQueryService.ParsedWorkflows wf = projectQueryService.parseWorkflowsDefensively(project);

        Map<String, Object> data = new LinkedHashMap<>(projectQueryService.toProjectSummary(project));
        data.put("basePackage", diagram.getBasePackage());
        data.put("projectName", diagram.getProjectName());
        data.put("entityNames", diagram.getEntities().stream().map(EntityDto::getName).toList());
        data.put("relationshipCount", diagram.getRelationships().size());
        data.put("enabledFeatures", diagram.getEnabledFeatures() != null ? diagram.getEnabledFeatures() : Map.of());
        data.put("workflowsStatus", wf.status().name());

        if (caller.hasScope("services:read")) {
            data.put("serviceCount", wf.servicesSummary().size());
            data.put("servicesSummary", wf.servicesSummary());
        }

        return McpToolExecutionResult.of(
                "Loaded project '" + project.getName() + "' (revision " + revision + ").",
                data,
                revision,
                wf.warnings(),
                project.getId()
        );
    }

    private UUID parseUuid(Object raw) {
        try {
            return UUID.fromString(String.valueOf(raw));
        } catch (Exception e) {
            throw McpDomainException.invalidDesign("Invalid projectId UUID.", "projectId");
        }
    }
}
