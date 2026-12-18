package com.example.scaffy.mcp.tools;

import com.example.scaffy.mcp.model.McpChangeRequest;
import com.example.scaffy.mcp.protocol.McpDomainException;
import com.example.scaffy.mcp.registry.McpFeatureGate;
import com.example.scaffy.mcp.registry.McpToolExecutionResult;
import com.example.scaffy.mcp.registry.McpToolHandler;
import com.example.scaffy.mcp.security.McpCallerContext;
import com.example.scaffy.mcp.service.McpProjectProjectionService;
import com.example.scaffy.mcp.service.McpProposalService;
import com.example.scaffy.mcp.service.McpRevisionHelper;
import com.example.scaffy.mcp.service.McpSourceResolver;
import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.EntityDto;
import com.example.scaffy.model.ValidationErrorDto;
import com.example.scaffy.service.ValidationService;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

import java.util.*;

@Component
@RequiredArgsConstructor
public class ProposeProjectTool implements McpToolHandler {

    private final McpSourceResolver sourceResolver;
    private final McpProjectProjectionService projectionService;
    private final McpProposalService proposalService;
    private final McpRevisionHelper revisionHelper;
    private final ValidationService validationService;
    private final ObjectMapper objectMapper;

    @Override
    public String name() { return "propose_project"; }

    @Override
    public String title() { return "Propose New Project"; }

    @Override
    public String description() {
        return "Create a pending proposal for a new Scaffy project from a built-in template or inline schema. Requires explicit human approval in Scaffy.";
    }

    @Override
    public String requiredScope() { return "projects:propose"; }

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
                    "name": { "type": "string", "minLength": 1, "maxLength": 200 },
                    "basePackage": { "type": "string", "minLength": 1, "maxLength": 200 },
                    "targetFramework": { "type": "string", "minLength": 1, "maxLength": 64 },
                    "initialDesign": {
                      "type": "object",
                      "properties": {
                        "kind": { "type": "string", "enum": ["template", "inline"] },
                        "templateId": { "type": "string", "maxLength": 100 },
                        "diagram": { "type": "object" }
                      },
                      "required": ["kind"],
                      "additionalProperties": false
                    },
                    "idempotencyKey": { "type": "string", "minLength": 1, "maxLength": 200 }
                  },
                  "required": ["name", "basePackage", "targetFramework", "initialDesign", "idempotencyKey"],
                  "additionalProperties": false
                }
                """;
    }

    @Override
    @SuppressWarnings("unchecked")
    public McpToolExecutionResult execute(McpCallerContext caller, Map<String, Object> arguments) {
        String name = String.valueOf(arguments.get("name")).trim();
        String basePackage = String.valueOf(arguments.get("basePackage")).trim();
        String targetFramework = String.valueOf(arguments.get("targetFramework")).trim();
        Map<String, Object> initialDesign = new LinkedHashMap<>((Map<String, Object>) arguments.get("initialDesign"));
        String idempotencyKey = String.valueOf(arguments.get("idempotencyKey")).trim();

        String kind = String.valueOf(initialDesign.get("kind"));
        if ("template".equals(kind)) {
            if (initialDesign.containsKey("diagram")) {
                throw McpDomainException.invalidDesign("Provide either templateId or diagram, never both.", "initialDesign");
            }
            initialDesign.put("targetFramework", targetFramework);
        } else if ("inline".equals(kind)) {
            if (initialDesign.containsKey("templateId")) {
                throw McpDomainException.invalidDesign("Provide either templateId or diagram, never both.", "initialDesign");
            }
        }

        McpSourceResolver.ResolvedSource resolved = sourceResolver.resolve(caller, initialDesign, false);
        DiagramDto candidate = resolved.diagram();
        candidate.setProjectName(name);
        candidate.setBasePackage(basePackage);
        candidate.setTargetFramework(targetFramework);
        projectionService.validateFrameworkFeatures(candidate);

        List<ValidationErrorDto> errors = validationService.validate(candidate);
        if (!errors.isEmpty()) {
            throw McpDomainException.invalidDesign(
                    "Initial design validation failed: " + errors.get(0).getMessage(),
                    errors.get(0).getProperty());
        }

        Map<String, Object> impact = new LinkedHashMap<>();
        impact.put("action", "CREATE_PROJECT");
        impact.put("projectName", name);
        impact.put("basePackage", basePackage);
        impact.put("targetFramework", targetFramework);
        impact.put("addedEntities", candidate.getEntities().stream().map(EntityDto::getName).toList());
        impact.put("relationshipCount", candidate.getRelationships() != null ? candidate.getRelationships().size() : 0);
        impact.put("warnings", List.of());

        String requestHash = hashArgs(arguments);
        McpChangeRequest proposal = proposalService.createProposal(
                caller, idempotencyKey, requestHash, "CREATE_PROJECT",
                null, null, name, targetFramework, arguments, candidate, null, impact);

        return McpToolExecutionResult.of(
                "Created pending project proposal " + proposal.getId() + ". Approve in Scaffy to create '" + name + "'.",
                proposalService.toResponseMap(proposal)
        );
    }

    private String hashArgs(Map<String, Object> arguments) {
        try {
            return revisionHelper.sha256Hex(objectMapper.writeValueAsString(arguments));
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }
}
