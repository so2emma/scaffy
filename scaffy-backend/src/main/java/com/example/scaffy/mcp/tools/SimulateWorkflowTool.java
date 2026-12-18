package com.example.scaffy.mcp.tools;

import com.example.scaffy.mcp.protocol.McpDomainException;
import com.example.scaffy.mcp.registry.McpFeatureGate;
import com.example.scaffy.mcp.registry.McpToolExecutionResult;
import com.example.scaffy.mcp.registry.McpToolHandler;
import com.example.scaffy.mcp.security.McpCallerContext;
import com.example.scaffy.mcp.service.McpPolicyService;
import com.example.scaffy.mcp.service.McpProjectQueryService;
import com.example.scaffy.mcp.service.McpRevisionHelper;
import com.example.scaffy.mcp.service.McpWorkflowSimulator;
import com.example.scaffy.model.Project;
import com.fasterxml.jackson.databind.JsonNode;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

import java.util.*;

@Component
@RequiredArgsConstructor
public class SimulateWorkflowTool implements McpToolHandler {

    private final McpPolicyService policyService;
    private final McpProjectQueryService projectQueryService;
    private final McpRevisionHelper revisionHelper;
    private final McpWorkflowSimulator simulator;

    @Override
    public String name() { return "simulate_workflow"; }

    @Override
    public String title() { return "Simulate Service Workflow"; }

    @Override
    public String description() {
        return "Run a pure, bounded, deterministic simulation of a saved workflow against caller-supplied sampleData and explicit stubs. Never touches real databases or external services.";
    }

    @Override
    public String requiredScope() { return "workflows:simulate"; }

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
                    "workflowId": { "type": "string", "minLength": 1, "maxLength": 120 },
                    "inputs": { "type": "object" },
                    "sampleData": { "type": "object" },
                    "stubs": { "type": "object" }
                  },
                  "required": ["projectId", "revision", "workflowId", "inputs", "sampleData"],
                  "additionalProperties": false
                }
                """;
    }

    @Override
    @SuppressWarnings("unchecked")
    public McpToolExecutionResult execute(McpCallerContext caller, Map<String, Object> arguments) {
        policyService.requireScope(caller, "projects:read");
        policyService.requireScope(caller, "services:read");

        UUID projectId = parseUuid(arguments.get("projectId"));
        String expectedRev = String.valueOf(arguments.get("revision")).trim();
        String workflowId = String.valueOf(arguments.get("workflowId")).trim();
        Map<String, Object> inputs = (Map<String, Object>) arguments.get("inputs");
        Map<String, List<Map<String, Object>>> sampleData = (Map<String, List<Map<String, Object>>>) arguments.get("sampleData");
        Map<String, Object> stubs = (Map<String, Object>) arguments.get("stubs");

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

        Map<String, Object> simResult = simulator.simulate(
                found, parsed.root().path("stateMachines"), inputs, sampleData, stubs);

        return McpToolExecutionResult.of(
                "Simulation " + simResult.get("stoppedReason") + " in " + simResult.get("stepCount") + " step(s) (simulated only).",
                simResult,
                currentRev,
                List.of("Result is from an in-memory deterministic simulation, not a live business transaction."),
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
