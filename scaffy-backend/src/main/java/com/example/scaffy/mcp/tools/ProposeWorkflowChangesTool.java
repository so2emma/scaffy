package com.example.scaffy.mcp.tools;

import com.example.scaffy.mcp.config.McpProperties;
import com.example.scaffy.mcp.model.McpChangeRequest;
import com.example.scaffy.mcp.protocol.McpDomainException;
import com.example.scaffy.mcp.registry.McpFeatureGate;
import com.example.scaffy.mcp.registry.McpToolExecutionResult;
import com.example.scaffy.mcp.registry.McpToolHandler;
import com.example.scaffy.mcp.security.McpCallerContext;
import com.example.scaffy.mcp.service.*;
import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.Project;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

import java.util.*;

@Component
@RequiredArgsConstructor
public class ProposeWorkflowChangesTool implements McpToolHandler {

    private final McpPolicyService policyService;
    private final McpProjectQueryService projectQueryService;
    private final McpProposalService proposalService;
    private final McpRevisionHelper revisionHelper;
    private final McpStepCatalogueService stepCatalogue;
    private final McpWorkflowValidator workflowValidator;
    private final McpProperties properties;
    private final ObjectMapper objectMapper;

    @Override
    public String name() { return "propose_workflow_changes"; }

    @Override
    public String title() { return "Propose Service Workflow Changes"; }

    @Override
    public String description() {
        return "Propose validated visual service and workflow graph changes (addService, addOperation, addStep, connectSteps, updateStepConfig) requiring explicit owner approval.";
    }

    @Override
    public String requiredScope() { return "services:propose"; }

    @Override
    public McpFeatureGate featureGate() { return McpFeatureGate.WORKFLOWS; }

    @Override
    public boolean readOnlyHint() { return false; }

    @Override
    public boolean idempotentHint() { return true; }

    @Override
    public String inputSchemaJson() {
        return """
                {
                  "type": "object",
                  "properties": {
                    "projectId": { "type": "string", "format": "uuid" },
                    "revision": { "type": "string", "minLength": 1, "maxLength": 64 },
                    "idempotencyKey": { "type": "string", "minLength": 1, "maxLength": 200 },
                    "operations": {
                      "type": "array",
                      "minItems": 1,
                      "maxItems": 100,
                      "items": {
                        "type": "object",
                        "properties": {
                          "op": { "type": "string", "enum": ["addService", "addOperation", "addStep", "connectSteps", "updateStepConfig"] },
                          "tempId": { "type": "string" },
                          "service": { "type": "object" },
                          "serviceId": { "type": "string" },
                          "operation": { "type": "object" },
                          "workflowId": { "type": "string" },
                          "step": { "type": "object" },
                          "sourceId": { "type": "string" },
                          "sourceHandle": { "type": "string" },
                          "targetId": { "type": "string" },
                          "stepId": { "type": "string" },
                          "config": { "type": "object" }
                        },
                        "required": ["op"],
                        "additionalProperties": false
                      }
                    }
                  },
                  "required": ["projectId", "revision", "idempotencyKey", "operations"],
                  "additionalProperties": false
                }
                """;
    }

    @Override
    @SuppressWarnings("unchecked")
    public McpToolExecutionResult execute(McpCallerContext caller, Map<String, Object> arguments) {
        policyService.requireScope(caller, "projects:read");
        UUID projectId = parseUuid(arguments.get("projectId"));
        String expectedRev = String.valueOf(arguments.get("revision")).trim();
        String idempotencyKey = String.valueOf(arguments.get("idempotencyKey")).trim();
        List<Map<String, Object>> operations = (List<Map<String, Object>>) arguments.get("operations");

        if (operations.size() > properties.getLimits().getMaxPatchOperations()) {
            throw McpDomainException.limitExceeded("Too many workflow operations.", "operations");
        }

        Project project = projectQueryService.getOwnedProjectReadOnly(caller.userId(), projectId);
        String currentRev = revisionHelper.revisionOf(project);
        if (!expectedRev.equals(currentRev)) {
            throw McpDomainException.revisionConflict("Project revision mismatch.", currentRev);
        }

        DiagramDto diagram = projectQueryService.parseDiagramSafely(project);
        if (!"SPRING_BOOT".equalsIgnoreCase(diagram.getTargetFramework())) {
            throw McpDomainException.unsupportedFeature(
                    "Visual workflow authoring is only supported for SPRING_BOOT projects.", "targetFramework");
        }

        // Load or initialize v5 envelope on a deep mutable copy
        ObjectNode envelope = loadOrInitEnvelope(project);
        ArrayNode servicesArr = (ArrayNode) envelope.get("services");
        ArrayNode workflowsArr = (ArrayNode) envelope.get("workflows");
        ArrayNode stateMachinesArr = (ArrayNode) envelope.get("stateMachines");

        Map<String, String> tempToRealId = new HashMap<>();
        Set<String> touchedWorkflowIds = new LinkedHashSet<>();
        List<String> summaryOps = new ArrayList<>();

        for (int i = 0; i < operations.size(); i++) {
            Map<String, Object> op = operations.get(i);
            String kind = String.valueOf(op.get("op"));
            String tempId = op.get("tempId") != null ? String.valueOf(op.get("tempId")).trim() : null;
            if (tempId != null && !tempId.isBlank() && tempToRealId.containsKey(tempId)) {
                throw McpDomainException.invalidDesign("Duplicate tempId in workflow patch: " + tempId, "operations[" + i + "].tempId", i);
            }

            switch (kind) {
                case "addService" -> {
                    Map<String, Object> svc = (Map<String, Object>) op.get("service");
                    if (svc == null || svc.get("name") == null) {
                        throw McpDomainException.invalidDesign("addService requires service.name.", "operations[" + i + "].service", i);
                    }
                    String realId = "svc-" + UUID.randomUUID().toString().substring(0, 8);
                    ObjectNode node = objectMapper.valueToTree(svc);
                    node.put("id", realId);
                    if (!node.has("enabled")) node.put("enabled", true);
                    if (!node.has("kind")) node.put("kind", node.has("entityName") ? "entity" : "standalone");
                    servicesArr.add(node);
                    if (tempId != null && !tempId.isBlank()) tempToRealId.put(tempId, realId);
                    summaryOps.add("addService:" + node.path("name").asText());
                }
                case "addOperation" -> {
                    String rawSvcId = op.get("serviceId") != null ? String.valueOf(op.get("serviceId")) : "";
                    String svcId = tempToRealId.getOrDefault(rawSvcId, rawSvcId);
                    if (!serviceExists(servicesArr, svcId)) {
                        throw McpDomainException.invalidDesign("Referenced serviceId does not exist: " + rawSvcId, "operations[" + i + "].serviceId", i);
                    }
                    Map<String, Object> opDef = (Map<String, Object>) op.get("operation");
                    if (opDef == null || opDef.get("name") == null) {
                        throw McpDomainException.invalidDesign("addOperation requires operation.name.", "operations[" + i + "].operation", i);
                    }
                    String realId = "wf-" + UUID.randomUUID().toString().substring(0, 8);
                    ObjectNode wfNode = objectMapper.valueToTree(opDef);
                    wfNode.put("id", realId);
                    wfNode.put("serviceId", svcId);
                    if (!wfNode.has("methodName")) wfNode.put("methodName", wfNode.path("name").asText());
                    if (!wfNode.has("enabled")) wfNode.put("enabled", true);
                    wfNode.put("customized", true);
                    if (!wfNode.has("nodes") || !wfNode.get("nodes").isArray()) wfNode.set("nodes", objectMapper.createArrayNode());
                    if (!wfNode.has("edges") || !wfNode.get("edges").isArray()) wfNode.set("edges", objectMapper.createArrayNode());
                    if (!wfNode.has("params") || !wfNode.get("params").isArray()) wfNode.set("params", objectMapper.createArrayNode());
                    workflowsArr.add(wfNode);
                    if (tempId != null && !tempId.isBlank()) tempToRealId.put(tempId, realId);
                    touchedWorkflowIds.add(realId);
                    summaryOps.add("addOperation:" + wfNode.path("methodName").asText());
                }
                case "addStep" -> {
                    String rawWfId = op.get("workflowId") != null ? String.valueOf(op.get("workflowId")) : "";
                    String wfId = tempToRealId.getOrDefault(rawWfId, rawWfId);
                    ObjectNode wfNode = findWorkflow(workflowsArr, wfId);
                    if (wfNode == null) {
                        throw McpDomainException.invalidDesign("Referenced workflowId does not exist: " + rawWfId, "operations[" + i + "].workflowId", i);
                    }
                    Map<String, Object> step = (Map<String, Object>) op.get("step");
                    if (step == null || step.get("kind") == null) {
                        throw McpDomainException.invalidDesign("addStep requires step.kind.", "operations[" + i + "].step", i);
                    }
                    String stepKind = String.valueOf(step.get("kind"));
                    if (stepCatalogue.find(stepKind).isEmpty()) {
                        throw McpDomainException.invalidDesign("Unsupported step kind: " + stepKind, "operations[" + i + "].step.kind", i);
                    }
                    String realId = "node-" + UUID.randomUUID().toString().substring(0, 8);
                    ArrayNode nodes = (ArrayNode) wfNode.get("nodes");
                    ObjectNode nodeObj = objectMapper.createObjectNode();
                    nodeObj.put("id", realId);
                    ObjectNode pos = objectMapper.createObjectNode();
                    pos.put("x", nodes.size() * 240);
                    pos.put("y", 100);
                    nodeObj.set("position", pos);
                    ObjectNode data = objectMapper.createObjectNode();
                    data.put("kind", stepKind);
                    data.put("title", step.get("title") != null ? String.valueOf(step.get("title")) : stepKind);
                    data.set("config", step.get("config") != null ? objectMapper.valueToTree(step.get("config")) : objectMapper.createObjectNode());
                    nodeObj.set("data", data);
                    nodes.add(nodeObj);
                    if (tempId != null && !tempId.isBlank()) tempToRealId.put(tempId, realId);
                    touchedWorkflowIds.add(wfId);
                    summaryOps.add("addStep:" + stepKind);
                }
                case "connectSteps" -> {
                    String rawWfId = op.get("workflowId") != null ? String.valueOf(op.get("workflowId")) : "";
                    String wfId = tempToRealId.getOrDefault(rawWfId, rawWfId);
                    ObjectNode wfNode = findWorkflow(workflowsArr, wfId);
                    if (wfNode == null) {
                        throw McpDomainException.invalidDesign("Referenced workflowId does not exist: " + rawWfId, "operations[" + i + "].workflowId", i);
                    }
                    String srcId = tempToRealId.getOrDefault(String.valueOf(op.get("sourceId")), String.valueOf(op.get("sourceId")));
                    String tgtId = tempToRealId.getOrDefault(String.valueOf(op.get("targetId")), String.valueOf(op.get("targetId")));
                    String handle = op.get("sourceHandle") != null ? String.valueOf(op.get("sourceHandle")) : "next";

                    JsonNode srcNode = findStep(wfNode, srcId);
                    JsonNode tgtNode = findStep(wfNode, tgtId);
                    if (srcNode == null || tgtNode == null) {
                        throw McpDomainException.invalidDesign("Orphan step reference in connectSteps.", "operations[" + i + "]", i);
                    }
                    String srcKind = srcNode.path("data").path("kind").asText("");
                    if (!stepCatalogue.isValidHandle(srcKind, handle)) {
                        throw McpDomainException.invalidDesign(
                                "Invalid sourceHandle '" + handle + "' for step kind '" + srcKind + "'.",
                                "operations[" + i + "].sourceHandle", i);
                    }
                    ObjectNode edge = objectMapper.createObjectNode();
                    edge.put("id", "edge-" + UUID.randomUUID().toString().substring(0, 8));
                    edge.put("source", srcId);
                    edge.put("sourceHandle", handle);
                    edge.put("target", tgtId);
                    ((ArrayNode) wfNode.get("edges")).add(edge);
                    touchedWorkflowIds.add(wfId);
                    summaryOps.add("connectSteps:" + handle);
                }
                case "updateStepConfig" -> {
                    String rawWfId = op.get("workflowId") != null ? String.valueOf(op.get("workflowId")) : "";
                    String wfId = tempToRealId.getOrDefault(rawWfId, rawWfId);
                    ObjectNode wfNode = findWorkflow(workflowsArr, wfId);
                    if (wfNode == null) {
                        throw McpDomainException.invalidDesign("Referenced workflowId does not exist: " + rawWfId, "operations[" + i + "].workflowId", i);
                    }
                    String stepId = tempToRealId.getOrDefault(String.valueOf(op.get("stepId")), String.valueOf(op.get("stepId")));
                    JsonNode stepNode = findStep(wfNode, stepId);
                    if (stepNode == null || !(stepNode instanceof ObjectNode stepObj)) {
                        throw McpDomainException.invalidDesign("Step not found: " + stepId, "operations[" + i + "].stepId", i);
                    }
                    ObjectNode dataObj = (ObjectNode) stepObj.get("data");
                    dataObj.set("config", objectMapper.valueToTree(op.get("config")));
                    touchedWorkflowIds.add(wfId);
                    summaryOps.add("updateStepConfig:" + stepId);
                }
                default -> throw McpDomainException.invalidDesign("Unsupported workflow op: " + kind, "operations[" + i + "].op", i);
            }
        }

        // Validate every touched workflow graph
        Set<String> smIds = new HashSet<>();
        for (JsonNode sm : stateMachinesArr) smIds.add(sm.path("id").asText(""));
        for (String wfId : touchedWorkflowIds) {
            ObjectNode wfNode = findWorkflow(workflowsArr, wfId);
            if (wfNode != null) {
                McpWorkflowValidator.ValidationReport report = workflowValidator.validate(diagram, wfNode, smIds);
                if (!report.valid()) {
                    throw McpDomainException.invalidDesign(
                            "Resulting workflow '" + wfNode.path("name").asText(wfId) + "' failed validation: "
                                    + report.findings().get(0).get("message"),
                            "operations");
                }
            }
        }

        String candidateWorkflowsJson;
        try {
            candidateWorkflowsJson = objectMapper.writeValueAsString(envelope);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }

        Map<String, Object> impact = new LinkedHashMap<>();
        impact.put("action", "WORKFLOW_CHANGE");
        impact.put("operations", summaryOps);
        impact.put("touchedWorkflowIds", List.copyOf(touchedWorkflowIds));
        impact.put("tempIdMapping", tempToRealId);

        String requestHash = hashArgs(arguments);
        McpChangeRequest proposal = proposalService.createProposal(
                caller, idempotencyKey, requestHash, "WORKFLOW_CHANGE",
                project.getId(), currentRev, project.getName(), diagram.getTargetFramework(),
                operations, diagram, candidateWorkflowsJson, impact);

        return McpToolExecutionResult.of(
                "Created pending workflow proposal " + proposal.getId() + " (" + operations.size() + " operation(s)). Approve in Scaffy to apply.",
                proposalService.toResponseMap(proposal),
                currentRev,
                List.of(),
                project.getId()
        );
    }

    private ObjectNode loadOrInitEnvelope(Project project) {
        String raw = project.getWorkflowsJson();
        if (raw != null && !raw.isBlank()) {
            try {
                JsonNode parsed = objectMapper.readTree(raw);
                if (parsed.isObject() && parsed.has("workflows") && parsed.get("workflows").isArray()) {
                    ObjectNode obj = (ObjectNode) parsed.deepCopy();
                    if (!obj.has("services") || !obj.get("services").isArray()) obj.set("services", objectMapper.createArrayNode());
                    if (!obj.has("stateMachines") || !obj.get("stateMachines").isArray()) obj.set("stateMachines", objectMapper.createArrayNode());
                    return obj;
                }
            } catch (Exception ex) {
                throw McpDomainException.unsupportedSnapshot("Existing workflowsJson cannot be edited because it is malformed.");
            }
        }
        ObjectNode fresh = objectMapper.createObjectNode();
        fresh.put("version", 5);
        fresh.set("services", objectMapper.createArrayNode());
        fresh.set("workflows", objectMapper.createArrayNode());
        fresh.set("stateMachines", objectMapper.createArrayNode());
        return fresh;
    }

    private boolean serviceExists(ArrayNode servicesArr, String svcId) {
        for (JsonNode s : servicesArr) {
            if (svcId.equals(s.path("id").asText(""))) return true;
        }
        return false;
    }

    private ObjectNode findWorkflow(ArrayNode workflowsArr, String wfId) {
        for (JsonNode w : workflowsArr) {
            if (wfId.equals(w.path("id").asText("")) && w instanceof ObjectNode obj) return obj;
        }
        return null;
    }

    private JsonNode findStep(ObjectNode wfNode, String stepId) {
        for (JsonNode n : wfNode.path("nodes")) {
            if (stepId.equals(n.path("id").asText(""))) return n;
        }
        return null;
    }

    private UUID parseUuid(Object raw) {
        try {
            return UUID.fromString(String.valueOf(raw));
        } catch (Exception e) {
            throw McpDomainException.invalidDesign("Invalid projectId UUID.", "projectId");
        }
    }

    private String hashArgs(Map<String, Object> arguments) {
        try {
            return revisionHelper.sha256Hex(objectMapper.writeValueAsString(arguments));
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }
}
