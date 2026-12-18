package com.example.scaffy.mcp.tools;

import com.example.scaffy.mcp.protocol.McpDomainException;
import com.example.scaffy.mcp.registry.McpFeatureGate;
import com.example.scaffy.mcp.registry.McpToolExecutionResult;
import com.example.scaffy.mcp.registry.McpToolHandler;
import com.example.scaffy.mcp.security.McpCallerContext;
import com.example.scaffy.mcp.service.*;
import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.Project;
import com.fasterxml.jackson.databind.JsonNode;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

import java.util.*;

@Component
@RequiredArgsConstructor
public class ValidateWorkflowTool implements McpToolHandler {

    private final McpPolicyService policyService;
    private final McpProjectQueryService projectQueryService;
    private final McpRevisionHelper revisionHelper;
    private final McpWorkflowValidator workflowValidator;

    @Override
    public String name() { return "validate_workflow"; }

    @Override
    public String title() { return "Validate Service Workflow"; }

    @Override
    public String description() {
        return "Validate a saved workflow graph for reachability, cycles, valid step kinds, handle connections, and schema/state-machine bindings.";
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

        DiagramDto diagram = projectQueryService.parseDiagramSafely(project);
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

        Set<String> smIds = new HashSet<>();
        for (JsonNode sm : parsed.root().path("stateMachines")) {
            smIds.add(sm.path("id").asText(""));
        }

        McpWorkflowValidator.ValidationReport report = workflowValidator.validate(diagram, found, smIds);
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("workflowId", workflowId);
        data.put("valid", report.valid());
        data.put("reachableNodeIds", report.reachableNodeIds());
        data.put("unreachableNodeIds", report.unreachableNodeIds());
        data.put("findings", report.findings());

        return McpToolExecutionResult.of(
                report.valid() ? "Workflow '" + workflowId + "' is valid." : "Workflow validation found " + report.findings().size() + " finding(s).",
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
