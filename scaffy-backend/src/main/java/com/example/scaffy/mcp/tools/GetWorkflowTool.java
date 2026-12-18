package com.example.scaffy.mcp.tools;

import com.example.scaffy.mcp.protocol.McpDomainException;
import com.example.scaffy.mcp.registry.McpFeatureGate;
import com.example.scaffy.mcp.registry.McpToolExecutionResult;
import com.example.scaffy.mcp.registry.McpToolHandler;
import com.example.scaffy.mcp.security.McpCallerContext;
import com.example.scaffy.mcp.service.McpPolicyService;
import com.example.scaffy.mcp.service.McpProjectQueryService;
import com.example.scaffy.mcp.service.McpRedactor;
import com.example.scaffy.mcp.service.McpRevisionHelper;
import com.example.scaffy.model.Project;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

import java.util.*;

@Component
@RequiredArgsConstructor
public class GetWorkflowTool implements McpToolHandler {

    private final McpPolicyService policyService;
    private final McpProjectQueryService projectQueryService;
    private final McpRevisionHelper revisionHelper;
    private final McpRedactor redactor;
    private final ObjectMapper objectMapper;

    @Override
    public String name() { return "get_workflow"; }

    @Override
    public String title() { return "Get Service Workflow Graph"; }

    @Override
    public String description() {
        return "Read a redacted service operation workflow graph (nodes, edges, handles, service binding) for a pinned project revision.";
    }

    @Override
    public String requiredScope() { return "services:read"; }

    @Override
    public McpFeatureGate featureGate() { return McpFeatureGate.WORKFLOWS; }

    @Override
    public String inputSchemaJson() {
        return """
                {
                  "type": "object",
                  "properties": {
                    "projectId": { "type": "string", "format": "uuid" },
                    "revision": { "type": "string", "minLength": 1, "maxLength": 64 },
                    "workflowId": { "type": "string", "minLength": 1, "maxLength": 120 }
                  },
                  "required": ["projectId", "revision", "workflowId"],
                  "additionalProperties": false
                }
                """;
    }

    @Override
    public McpToolExecutionResult execute(McpCallerContext caller, Map<String, Object> arguments) {
        policyService.requireScope(caller, "projects:read");
        UUID projectId = parseUuid(arguments.get("projectId"));
        String expectedRev = String.valueOf(arguments.get("revision")).trim();
        String workflowId = String.valueOf(arguments.get("workflowId")).trim();

        Project project = projectQueryService.getOwnedProjectReadOnly(caller.userId(), projectId);
        String currentRev = revisionHelper.revisionOf(project);
        if (!expectedRev.equals(currentRev)) {
            throw McpDomainException.revisionConflict("Project revision mismatch.", currentRev);
        }

        McpProjectQueryService.ParsedWorkflows parsed = projectQueryService.parseWorkflowsDefensively(project);
        if (parsed.status() != McpProjectQueryService.WorkflowsStatus.V5 || parsed.root() == null) {
            throw McpDomainException.unsupportedSnapshot("Project does not contain a readable v5 workflows envelope.");
        }

        JsonNode found = null;
        for (JsonNode wf : parsed.root().path("workflows")) {
            if (workflowId.equals(wf.path("id").asText(""))) {
                found = wf;
                break;
            }
        }
        if (found == null) {
            throw McpDomainException.notFound("Workflow not found: " + workflowId);
        }

        Object rawMap = objectMapper.convertValue(found, Object.class);
        Object redacted = redactor.redactObject(rawMap);

        Map<String, Object> data = new LinkedHashMap<>();
        data.put("projectId", projectId.toString());
        data.put("revision", currentRev);
        data.put("workflow", redacted);

        return McpToolExecutionResult.of(
                "Loaded workflow '" + found.path("name").asText(workflowId) + "'.",
                data,
                currentRev,
                parsed.warnings(),
                projectId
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
