package com.example.scaffy.mcp.tools;

import com.example.scaffy.mcp.config.McpProperties;
import com.example.scaffy.mcp.model.McpChangeRequest;
import com.example.scaffy.mcp.protocol.McpDomainException;
import com.example.scaffy.mcp.registry.McpFeatureGate;
import com.example.scaffy.mcp.registry.McpToolExecutionResult;
import com.example.scaffy.mcp.registry.McpToolHandler;
import com.example.scaffy.mcp.security.McpCallerContext;
import com.example.scaffy.mcp.service.*;
import com.example.scaffy.model.*;
import com.example.scaffy.service.ValidationService;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

import java.util.*;

@Component
@RequiredArgsConstructor
public class ProposeSchemaChangesTool implements McpToolHandler {

    private final McpPolicyService policyService;
    private final McpProjectQueryService projectQueryService;
    private final McpProjectProjectionService projectionService;
    private final McpProposalService proposalService;
    private final McpRevisionHelper revisionHelper;
    private final ValidationService validationService;
    private final McpProperties properties;
    private final ObjectMapper objectMapper;

    @Override
    public String name() { return "propose_schema_changes"; }

    @Override
    public String title() { return "Propose Schema Changes"; }

    @Override
    public String description() {
        return "Propose a validated batch of additive schema operations (addEntity, addAttribute, addRelationship, setFeature) against a pinned project revision. Requires explicit owner approval in Scaffy.";
    }

    @Override
    public String requiredScope() { return "schema:propose"; }

    @Override
    public McpFeatureGate featureGate() { return McpFeatureGate.PROPOSALS; }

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
                          "op": { "type": "string", "enum": ["addEntity", "addAttribute", "addRelationship", "setFeature"] },
                          "entity": { "type": "object" },
                          "entityName": { "type": "string" },
                          "attribute": { "type": "object" },
                          "relationship": { "type": "object" },
                          "featureId": { "type": "string" },
                          "enabled": { "type": "boolean" }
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
        String expectedRevision = String.valueOf(arguments.get("revision")).trim();
        String idempotencyKey = String.valueOf(arguments.get("idempotencyKey")).trim();
        List<Map<String, Object>> operations = (List<Map<String, Object>>) arguments.get("operations");

        if (operations.size() > properties.getLimits().getMaxPatchOperations()) {
            throw McpDomainException.limitExceeded(
                    "Operation count exceeds limit of " + properties.getLimits().getMaxPatchOperations() + ".",
                    "operations");
        }

        Project project = projectQueryService.getOwnedProjectReadOnly(caller.userId(), projectId);
        String currentRevision = revisionHelper.revisionOf(project);
        if (!expectedRevision.equals(currentRevision)) {
            throw McpDomainException.revisionConflict(
                    "Project revision mismatch. Reload and submit a fresh proposal.",
                    currentRevision);
        }

        DiagramDto candidate = projectQueryService.parseDiagramSafely(project);
        if (candidate.getEntities() == null) candidate.setEntities(new ArrayList<>());
        if (candidate.getRelationships() == null) candidate.setRelationships(new ArrayList<>());
        if (candidate.getEnabledFeatures() == null) candidate.setEnabledFeatures(new LinkedHashMap<>());

        List<String> addedEntities = new ArrayList<>();
        List<String> addedAttributes = new ArrayList<>();
        List<String> addedRelationships = new ArrayList<>();
        Map<String, Boolean> featureChanges = new LinkedHashMap<>();

        for (int i = 0; i < operations.size(); i++) {
            final int opIdx = i;
            Map<String, Object> op = operations.get(i);
            String kind = String.valueOf(op.get("op"));
            switch (kind) {
                case "addEntity" -> {
                    Object rawEntity = op.get("entity");
                    if (!(rawEntity instanceof Map<?, ?>)) {
                        throw McpDomainException.invalidDesign("addEntity requires an 'entity' object.", "operations[" + i + "].entity", i);
                    }
                    EntityDto entity = objectMapper.convertValue(rawEntity, EntityDto.class);
                    if (entity.getName() == null || entity.getName().isBlank()) {
                        throw McpDomainException.invalidDesign("Entity name is required.", "operations[" + i + "].entity.name", i);
                    }
                    boolean exists = candidate.getEntities().stream()
                            .anyMatch(e -> e.getName() != null && e.getName().equalsIgnoreCase(entity.getName()));
                    if (exists) {
                        throw McpDomainException.invalidDesign("Entity already exists: " + entity.getName(), "operations[" + i + "].entity.name", i);
                    }
                    candidate.getEntities().add(entity);
                    addedEntities.add(entity.getName());
                }
                case "addAttribute" -> {
                    String entityName = op.get("entityName") != null ? String.valueOf(op.get("entityName")).trim() : "";
                    Object rawAttr = op.get("attribute");
                    if (entityName.isBlank() || !(rawAttr instanceof Map<?, ?>)) {
                        throw McpDomainException.invalidDesign("addAttribute requires 'entityName' and 'attribute'.", "operations[" + i + "]", i);
                    }
                    EntityDto target = candidate.getEntities().stream()
                            .filter(e -> e.getName() != null && e.getName().equals(entityName))
                            .findFirst()
                            .orElseThrow(() -> McpDomainException.invalidDesign("Entity not found: " + entityName, "operations[" + opIdx + "].entityName", opIdx));
                    AttributeDto attr = objectMapper.convertValue(rawAttr, AttributeDto.class);
                    if (target.getAttributes() == null) target.setAttributes(new ArrayList<>());
                    boolean dup = target.getAttributes().stream()
                            .anyMatch(a -> a.getName() != null && a.getName().equalsIgnoreCase(attr.getName()));
                    if (dup) {
                        throw McpDomainException.invalidDesign("Attribute already exists: " + entityName + "." + attr.getName(),
                                "operations[" + i + "].attribute.name", i);
                    }
                    target.getAttributes().add(attr);
                    addedAttributes.add(entityName + "." + attr.getName());
                }
                case "addRelationship" -> {
                    Object rawRel = op.get("relationship");
                    if (!(rawRel instanceof Map<?, ?>)) {
                        throw McpDomainException.invalidDesign("addRelationship requires a 'relationship' object.", "operations[" + i + "].relationship", i);
                    }
                    RelationshipDto rel = objectMapper.convertValue(rawRel, RelationshipDto.class);
                    candidate.getRelationships().add(rel);
                    addedRelationships.add(rel.getFrom() + "." + rel.getFromField() + " -> " + rel.getTo());
                }
                case "setFeature" -> {
                    String featureId = op.get("featureId") != null ? String.valueOf(op.get("featureId")).trim() : "";
                    if (featureId.isBlank() || !(op.get("enabled") instanceof Boolean enabled)) {
                        throw McpDomainException.invalidDesign("setFeature requires 'featureId' and boolean 'enabled'.", "operations[" + i + "]", i);
                    }
                    candidate.getEnabledFeatures().put(featureId, enabled);
                    featureChanges.put(featureId, enabled);
                }
                default -> throw McpDomainException.invalidDesign("Unsupported operation: " + kind, "operations[" + i + "].op", i);
            }
        }

        projectionService.validateFrameworkFeatures(candidate);
        List<ValidationErrorDto> valErrors = validationService.validate(candidate);
        if (!valErrors.isEmpty()) {
            ValidationErrorDto first = valErrors.get(0);
            throw McpDomainException.invalidDesign(
                    "Resulting schema failed validation: " + first.getMessage(),
                    first.getProperty());
        }

        Map<String, Object> impact = new LinkedHashMap<>();
        impact.put("action", "SCHEMA_CHANGE");
        impact.put("addedEntities", addedEntities);
        impact.put("addedAttributes", addedAttributes);
        impact.put("addedRelationships", addedRelationships);
        impact.put("featureChanges", featureChanges);
        impact.put("operationCount", operations.size());
        impact.put("warnings", List.of("Review SQL/database migration impact before deploying schema changes."));

        String requestHash = hashArgs(arguments);
        McpChangeRequest proposal = proposalService.createProposal(
                caller, idempotencyKey, requestHash, "SCHEMA_CHANGE",
                project.getId(), currentRevision, project.getName(), candidate.getTargetFramework(),
                operations, candidate, null, impact);

        return McpToolExecutionResult.of(
                "Created pending schema proposal " + proposal.getId() + " (" + operations.size() + " operation(s)). Approve in Scaffy to apply.",
                proposalService.toResponseMap(proposal),
                currentRevision,
                List.of(),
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

    private String hashArgs(Map<String, Object> arguments) {
        try {
            return revisionHelper.sha256Hex(objectMapper.writeValueAsString(arguments));
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }
}
