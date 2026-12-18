package com.example.scaffy.mcp.service;

import com.example.scaffy.mcp.protocol.McpDomainException;
import com.example.scaffy.model.*;
import com.example.scaffy.service.CodeGeneratorService;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

import java.util.*;

/**
 * Pure, deterministic server-side projection from a saved Project snapshot (diagramJson + workflowsJson)
 * into a fresh generator DiagramDto matching frontend serviceSpec.ts semantics.
 * Never mutates the database or input Project.
 */
@Service
@RequiredArgsConstructor
public class McpProjectProjectionService {

    public record ProjectionResult(
            DiagramDto diagram,
            String revision,
            List<String> warnings,
            boolean hasVisualWorkflows,
            boolean workflowsIncluded
    ) {}

    private final ObjectMapper objectMapper;
    private final CodeGeneratorService codeGeneratorService;
    private final McpRevisionHelper revisionHelper;
    private final McpRedactor redactor;

    public ProjectionResult project(Project project, boolean schemaOnly) {
        if (project == null || project.getDiagramJson() == null || project.getDiagramJson().isBlank()) {
            throw McpDomainException.unsupportedSnapshot("Saved project has no diagramJson.");
        }

        DiagramDto diagram;
        try {
            diagram = objectMapper.readValue(project.getDiagramJson(), DiagramDto.class);
        } catch (Exception ex) {
            throw McpDomainException.unsupportedSnapshot("Saved diagramJson is malformed.");
        }

        if (diagram.getTargetFramework() == null || diagram.getTargetFramework().isBlank()) {
            diagram.setTargetFramework(project.getTargetFramework() != null ? project.getTargetFramework() : "SPRING_BOOT");
        }
        if (diagram.getEntities() == null) diagram.setEntities(new ArrayList<>());
        if (diagram.getRelationships() == null) diagram.setRelationships(new ArrayList<>());

        validateFrameworkFeatures(diagram);

        String revision = revisionHelper.revisionOf(project);
        List<String> warnings = new ArrayList<>();
        String rawWf = project.getWorkflowsJson();

        if (rawWf == null || rawWf.isBlank()) {
            // Diagram-only project: services stays null to preserve existing Java default CRUD semantics.
            return new ProjectionResult(diagram, revision, warnings, false, false);
        }

        JsonNode root;
        try {
            root = objectMapper.readTree(rawWf);
        } catch (Exception ex) {
            if (schemaOnly) {
                warnings.add("Saved workflowsJson is malformed; proceeding with schemaOnly=true.");
                diagram.setServices(null);
                diagram.setStateMachines(null);
                return new ProjectionResult(diagram, revision, warnings, true, false);
            }
            throw McpDomainException.unsupportedSnapshot(
                    "Saved workflowsJson is malformed JSON. Repair workflows or pass schemaOnly=true.");
        }

        boolean isSpringBoot = "SPRING_BOOT".equalsIgnoreCase(diagram.getTargetFramework());

        if (root.isObject() && root.has("workflows") && root.get("workflows").isArray()) {
            int version = root.path("version").asInt(5);
            if (version > 5) {
                if (schemaOnly) {
                    warnings.add("Workflows envelope version " + version + " is newer than v5; omitted under schemaOnly=true.");
                    diagram.setServices(null);
                    diagram.setStateMachines(null);
                    return new ProjectionResult(diagram, revision, warnings, true, false);
                }
                throw McpDomainException.unsupportedSnapshot(
                        "Unsupported workflows envelope version " + version + ". Upgrade Scaffy or pass schemaOnly=true.");
            }

            boolean hasWorkflowContent = root.path("workflows").size() > 0
                    || (root.has("services") && root.get("services").isArray() && root.get("services").size() > 0);

            if (!isSpringBoot && hasWorkflowContent) {
                if (!schemaOnly) {
                    throw McpDomainException.unsupportedFeature(
                            "Target framework '" + diagram.getTargetFramework()
                                    + "' does not support visual workflows. Switch to SPRING_BOOT or set schemaOnly=true.",
                            "targetFramework");
                }
                warnings.add("Visual workflows are not supported for " + diagram.getTargetFramework()
                        + " and were omitted because schemaOnly=true was requested.");
                diagram.setServices(null);
                diagram.setStateMachines(null);
                return new ProjectionResult(diagram, revision, warnings, true, false);
            }

            if (schemaOnly) {
                if (hasWorkflowContent) {
                    warnings.add("Saved visual services/workflows were omitted because schemaOnly=true was requested.");
                }
                diagram.setServices(null);
                diagram.setStateMachines(null);
                return new ProjectionResult(diagram, revision, warnings, hasWorkflowContent, false);
            }

            // Project v5 envelope into ServiceSpecDto & StateMachineSpecDto
            List<ServiceSpecDto> services = projectV5Services(root);
            List<StateMachineSpecDto> stateMachines = projectV5StateMachines(root);
            checkForUnsafeLiteralSecrets(services);

            diagram.setServices(services);
            if (!stateMachines.isEmpty()) {
                diagram.setStateMachines(stateMachines);
            }
            return new ProjectionResult(diagram, revision, warnings, hasWorkflowContent, true);
        }

        if (root.isArray()) {
            boolean hasEntries = root.size() > 0;
            if (!isSpringBoot && hasEntries) {
                if (!schemaOnly) {
                    throw McpDomainException.unsupportedFeature(
                            "Target framework '" + diagram.getTargetFramework()
                                    + "' does not support legacy visual workflows. Set schemaOnly=true.",
                            "targetFramework");
                }
                warnings.add("Legacy workflows omitted for " + diagram.getTargetFramework() + " under schemaOnly=true.");
                diagram.setServices(null);
                diagram.setStateMachines(null);
                return new ProjectionResult(diagram, revision, warnings, true, false);
            }
            if (schemaOnly) {
                warnings.add("Legacy workflows omitted because schemaOnly=true was requested.");
                diagram.setServices(null);
                diagram.setStateMachines(null);
                return new ProjectionResult(diagram, revision, warnings, hasEntries, false);
            }
            warnings.add("Migrated legacy workflow array on an in-memory copy; saved project was not modified.");
            List<ServiceSpecDto> migrated = migrateLegacyWorkflowArray(root);
            checkForUnsafeLiteralSecrets(migrated);
            diagram.setServices(migrated);
            return new ProjectionResult(diagram, revision, warnings, hasEntries, true);
        }

        if (schemaOnly) {
            warnings.add("Unrecognized workflowsJson format omitted under schemaOnly=true.");
            diagram.setServices(null);
            diagram.setStateMachines(null);
            return new ProjectionResult(diagram, revision, warnings, true, false);
        }
        throw McpDomainException.unsupportedSnapshot("Unrecognized workflowsJson structure.");
    }

    public void validateFrameworkFeatures(DiagramDto diagram) {
        String fwId = diagram.getTargetFramework() != null ? diagram.getTargetFramework() : "SPRING_BOOT";
        FrameworkDescriptor fw = codeGeneratorService.getAvailableFrameworks().stream()
                .filter(f -> f.frameworkId().equalsIgnoreCase(fwId))
                .findFirst()
                .orElseThrow(() -> McpDomainException.unsupportedFeature(
                        "Unsupported target framework: " + fwId, "targetFramework"));

        if (diagram.getEnabledFeatures() != null && !diagram.getEnabledFeatures().isEmpty()) {
            Set<String> allowed = new HashSet<>();
            if (fw.availableFeatures() != null) {
                fw.availableFeatures().forEach(f -> allowed.add(f.id()));
            }
            for (Map.Entry<String, Boolean> entry : diagram.getEnabledFeatures().entrySet()) {
                if (Boolean.TRUE.equals(entry.getValue()) && !allowed.contains(entry.getKey())) {
                    throw McpDomainException.unsupportedFeature(
                            "Feature '" + entry.getKey() + "' is not supported by framework " + fw.frameworkId() + ".",
                            "enabledFeatures." + entry.getKey());
                }
            }
        }
    }

    private List<ServiceSpecDto> projectV5Services(JsonNode root) {
        Map<String, List<ServiceOperationSpecDto>> opsByService = new LinkedHashMap<>();
        for (JsonNode wf : root.path("workflows")) {
            String svcId = wf.path("serviceId").asText("");
            if (svcId.isBlank()) continue;
            opsByService.computeIfAbsent(svcId, k -> new ArrayList<>()).add(mapOperation(wf));
        }

        List<ServiceSpecDto> services = new ArrayList<>();
        if (root.has("services") && root.get("services").isArray()) {
            for (JsonNode svcNode : root.get("services")) {
                ServiceSpecDto svc = new ServiceSpecDto();
                svc.setId(svcNode.path("id").asText(""));
                svc.setName(svcNode.path("name").asText(""));
                svc.setKind(svcNode.path("kind").asText("entity"));
                if (svcNode.has("entityName") && !svcNode.get("entityName").isNull()) {
                    svc.setEntityName(svcNode.get("entityName").asText());
                }
                if (svcNode.has("basePath") && !svcNode.get("basePath").isNull()) {
                    svc.setBasePath(svcNode.get("basePath").asText());
                }
                svc.setEnabled(svcNode.path("enabled").asBoolean(true));
                svc.setOperations(opsByService.getOrDefault(svc.getId(), new ArrayList<>()));
                services.add(svc);
            }
        }
        return services;
    }

    private ServiceOperationSpecDto mapOperation(JsonNode wf) {
        ServiceOperationSpecDto op = new ServiceOperationSpecDto();
        op.setId(wf.path("id").asText(""));
        String name = wf.path("name").asText("");
        op.setName(name);
        op.setMethodName(wf.path("methodName").asText(name));
        op.setDescription(wf.path("description").asText(""));
        op.setEnabled(wf.path("enabled").asBoolean(true));
        if (wf.has("crudRole") && !wf.get("crudRole").isNull()) {
            op.setCrudRole(wf.get("crudRole").asText());
        }
        op.setCustomized(wf.path("customized").asBoolean(false));
        op.setReadOnly(wf.path("readOnly").asBoolean(false));
        if (wf.has("returnType") && !wf.get("returnType").isNull()) {
            op.setReturnType(wf.get("returnType").asText());
        }
        if (wf.has("params") && wf.get("params").isArray()) {
            op.setParams(objectMapper.convertValue(wf.get("params"), new TypeReference<>() {}));
        }
        if (wf.has("customInputFields") && wf.get("customInputFields").isArray()) {
            op.setCustomInputFields(objectMapper.convertValue(wf.get("customInputFields"), new TypeReference<>() {}));
        }
        if (wf.has("exposure") && wf.get("exposure").isObject()) {
            op.setExposure(objectMapper.convertValue(wf.get("exposure"), ServiceOperationSpecDto.OperationExposureDto.class));
        }
        if (wf.has("backgroundJob") && wf.get("backgroundJob").isObject()) {
            op.setBackgroundJob(objectMapper.convertValue(wf.get("backgroundJob"), ServiceOperationSpecDto.BackgroundJobDto.class));
        }

        List<ServiceOperationSpecDto.ServiceNodeDto> nodes = new ArrayList<>();
        if (wf.has("nodes") && wf.get("nodes").isArray()) {
            for (JsonNode n : wf.get("nodes")) {
                ServiceOperationSpecDto.ServiceNodeDto dto = new ServiceOperationSpecDto.ServiceNodeDto();
                dto.setId(n.path("id").asText(""));
                JsonNode data = n.has("data") && n.get("data").isObject() ? n.get("data") : n;
                dto.setKind(data.path("kind").asText(""));
                dto.setTitle(data.path("title").asText(""));
                if (data.has("config") && data.get("config").isObject()) {
                    dto.setConfig(objectMapper.convertValue(data.get("config"), new TypeReference<>() {}));
                } else {
                    dto.setConfig(new LinkedHashMap<>());
                }
                nodes.add(dto);
            }
        }
        op.setNodes(nodes);

        List<ServiceOperationSpecDto.ServiceEdgeDto> edges = new ArrayList<>();
        if (wf.has("edges") && wf.get("edges").isArray()) {
            for (JsonNode e : wf.get("edges")) {
                ServiceOperationSpecDto.ServiceEdgeDto dto = new ServiceOperationSpecDto.ServiceEdgeDto();
                dto.setId(e.path("id").asText(""));
                dto.setSource(e.path("source").asText(""));
                dto.setSourceHandle(e.path("sourceHandle").asText("out"));
                dto.setTarget(e.path("target").asText(""));
                edges.add(dto);
            }
        }
        op.setEdges(edges);
        return op;
    }

    private List<StateMachineSpecDto> projectV5StateMachines(JsonNode root) {
        Map<String, StateMachineSpecDto> byId = new LinkedHashMap<>();
        if (root.has("stateMachines") && root.get("stateMachines").isArray()) {
            for (JsonNode sm : root.get("stateMachines")) {
                StateMachineSpecDto dto = objectMapper.convertValue(sm, StateMachineSpecDto.class);
                if (dto.getId() != null) byId.put(dto.getId(), dto);
            }
        }
        for (JsonNode wf : root.path("workflows")) {
            if (wf.has("stateMachines") && wf.get("stateMachines").isArray()) {
                for (JsonNode sm : wf.get("stateMachines")) {
                    StateMachineSpecDto dto = objectMapper.convertValue(sm, StateMachineSpecDto.class);
                    if (dto.getId() != null) byId.putIfAbsent(dto.getId(), dto);
                }
            }
        }
        return new ArrayList<>(byId.values());
    }

    private List<ServiceSpecDto> migrateLegacyWorkflowArray(JsonNode array) {
        Map<String, ServiceSpecDto> grouped = new LinkedHashMap<>();
        for (JsonNode wf : array) {
            if (!wf.isObject() || !wf.has("id") || !wf.has("name")) {
                throw McpDomainException.unsupportedSnapshot("Legacy workflow array contains malformed entries.");
            }
            String entityName = wf.has("entityName") && !wf.get("entityName").isNull()
                    ? wf.get("entityName").asText() : null;
            String svcKey = entityName != null && !entityName.isBlank() ? "entity:" + entityName : "standalone:legacy";
            ServiceSpecDto svc = grouped.computeIfAbsent(svcKey, k -> {
                ServiceSpecDto s = new ServiceSpecDto();
                s.setId("migrated-" + (entityName != null ? entityName.toLowerCase(Locale.ROOT) : "standalone"));
                s.setName(entityName != null ? entityName + "Service" : "WorkflowService");
                s.setKind(entityName != null ? "entity" : "standalone");
                s.setEntityName(entityName);
                s.setEnabled(true);
                return s;
            });
            svc.getOperations().add(mapOperation(wf));
        }
        return new ArrayList<>(grouped.values());
    }

    private void checkForUnsafeLiteralSecrets(List<ServiceSpecDto> services) {
        if (services == null) return;
        for (ServiceSpecDto svc : services) {
            if (svc.getOperations() == null) continue;
            for (ServiceOperationSpecDto op : svc.getOperations()) {
                if (op.getNodes() == null) continue;
                for (ServiceOperationSpecDto.ServiceNodeDto node : op.getNodes()) {
                    if (node.getConfig() != null) {
                        inspectConfigForSecrets(node.getConfig(), "services." + svc.getName() + "." + op.getMethodName() + "." + node.getId());
                    }
                }
            }
        }
    }

    private void inspectConfigForSecrets(Map<?, ?> map, String path) {
        for (Map.Entry<?, ?> entry : map.entrySet()) {
            String key = String.valueOf(entry.getKey());
            Object val = entry.getValue();
            if (val instanceof Map<?, ?> nested) {
                inspectConfigForSecrets(nested, path + "." + key);
            } else if (val instanceof String s && !s.isBlank()) {
                boolean isEnvRef = s.startsWith("${") && s.endsWith("}");
                if (!isEnvRef && (redactor.isSensitiveKey(key) || !s.equals(redactor.redactString(s)))) {
                    throw McpDomainException.invalidDesign(
                            "Workflow step contains a literal secret or credential at '" + path + "." + key
                                    + "'. Replace it with an environment placeholder like ${MY_SECRET} before exporting.",
                            path + "." + key);
                }
            }
        }
    }
}
