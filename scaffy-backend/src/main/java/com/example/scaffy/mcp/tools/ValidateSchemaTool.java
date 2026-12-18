package com.example.scaffy.mcp.tools;

import com.example.scaffy.mcp.registry.McpFeatureGate;
import com.example.scaffy.mcp.registry.McpToolExecutionResult;
import com.example.scaffy.mcp.registry.McpToolHandler;
import com.example.scaffy.mcp.security.McpCallerContext;
import com.example.scaffy.mcp.service.McpSourceResolver;
import com.example.scaffy.model.ValidationErrorDto;
import com.example.scaffy.service.ValidationService;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

import java.util.*;

@Component
@RequiredArgsConstructor
public class ValidateSchemaTool implements McpToolHandler {

    private final McpSourceResolver sourceResolver;
    private final ValidationService validationService;

    @Override
    public String name() { return "validate_schema"; }

    @Override
    public String title() { return "Validate Schema"; }

    @Override
    public String description() {
        return "Validate a saved project revision, built-in template, or bounded inline schema against Scaffy's ERD and framework rules.";
    }

    @Override
    public String requiredScope() { return "schema:validate"; }

    @Override
    public McpFeatureGate featureGate() { return McpFeatureGate.GENERATION; }

    @Override
    public String inputSchemaJson() {
        return """
                {
                  "type": "object",
                  "properties": {
                    "source": {
                      "type": "object",
                      "description": "Discriminated union: {kind:'project',projectId,revision}, {kind:'template',templateId,targetFramework}, or {kind:'inline',diagram}.",
                      "properties": {
                        "kind": { "type": "string", "enum": ["project", "template", "inline"] },
                        "projectId": { "type": "string", "format": "uuid" },
                        "revision": { "type": "string", "maxLength": 64 },
                        "templateId": { "type": "string", "maxLength": 100 },
                        "targetFramework": { "type": "string", "maxLength": 64 },
                        "diagram": { "type": "object" }
                      },
                      "required": ["kind"],
                      "additionalProperties": false
                    },
                    "schemaOnly": { "type": "boolean" }
                  },
                  "required": ["source"],
                  "additionalProperties": false
                }
                """;
    }

    @Override
    @SuppressWarnings("unchecked")
    public McpToolExecutionResult execute(McpCallerContext caller, Map<String, Object> arguments) {
        Map<String, Object> sourceMap = (Map<String, Object>) arguments.get("source");
        boolean schemaOnly = Boolean.TRUE.equals(arguments.get("schemaOnly"));

        McpSourceResolver.ResolvedSource resolved = sourceResolver.resolve(caller, sourceMap, schemaOnly);
        List<ValidationErrorDto> errors = validationService.validate(resolved.diagram());

        List<Map<String, Object>> issues = errors.stream().map(err -> {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("severity", "ERROR");
            m.put("type", err.getType());
            m.put("target", err.getTarget());
            if (err.getProperty() != null) m.put("property", err.getProperty());
            m.put("message", err.getMessage());
            return m;
        }).toList();

        boolean valid = issues.isEmpty();
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("valid", valid);
        data.put("issues", issues);
        data.put("warnings", resolved.warnings());
        data.put("checksPerformed", List.of("schema_structure", "entity_naming", "attribute_types", "primary_keys", "relationships", "circular_mandatory_dependencies", "framework_features"));

        return McpToolExecutionResult.of(
                valid ? "Schema is valid with 0 errors." : "Schema validation found " + issues.size() + " issue(s).",
                data,
                resolved.revision(),
                resolved.warnings(),
                resolved.projectId()
        );
    }
}
