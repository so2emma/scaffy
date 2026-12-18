package com.example.scaffy.mcp.tools;

import com.example.scaffy.mcp.protocol.McpDomainException;
import com.example.scaffy.mcp.registry.McpFeatureGate;
import com.example.scaffy.mcp.registry.McpToolExecutionResult;
import com.example.scaffy.mcp.registry.McpToolHandler;
import com.example.scaffy.mcp.security.McpCallerContext;
import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.TemplateDescriptor;
import com.example.scaffy.service.TemplateService;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

@Component
@RequiredArgsConstructor
public class GetTemplateTool implements McpToolHandler {

    private final TemplateService templateService;

    @Override
    public String name() { return "get_template"; }

    @Override
    public String title() { return "Get Built-in Template"; }

    @Override
    public String description() {
        return "Retrieve metadata and sanitised schema diagram for a built-in Scaffy template.";
    }

    @Override
    public String requiredScope() { return "catalogue:read"; }

    @Override
    public McpFeatureGate featureGate() { return McpFeatureGate.READS; }

    @Override
    public String inputSchemaJson() {
        return """
                {
                  "type": "object",
                  "properties": {
                    "templateId": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 100,
                      "description": "Built-in template ID (e.g. cms, hotel-booking, ecommerce)."
                    }
                  },
                  "required": ["templateId"],
                  "additionalProperties": false
                }
                """;
    }

    @Override
    public McpToolExecutionResult execute(McpCallerContext caller, Map<String, Object> arguments) {
        String templateId = String.valueOf(arguments.get("templateId")).trim();
        DiagramDto diagram = templateService.getTemplateDiagram(templateId);
        if (diagram == null) {
            throw McpDomainException.notFound("Template not found: " + templateId);
        }
        TemplateDescriptor meta = templateService.getAvailableTemplates().stream()
                .filter(t -> templateId.equals(t.getId()))
                .findFirst()
                .orElse(null);

        Map<String, Object> data = new LinkedHashMap<>();
        data.put("templateId", templateId);
        if (meta != null) {
            data.put("name", meta.getName());
            data.put("description", meta.getDescription());
            data.put("category", meta.getCategory());
            data.put("entityCount", meta.getEntityCount());
        }
        Map<String, Object> sanitisedDiagram = new LinkedHashMap<>();
        sanitisedDiagram.put("projectName", diagram.getProjectName());
        sanitisedDiagram.put("basePackage", diagram.getBasePackage());
        sanitisedDiagram.put("targetFramework", diagram.getTargetFramework());
        sanitisedDiagram.put("entities", diagram.getEntities() != null ? diagram.getEntities() : List.of());
        sanitisedDiagram.put("relationships", diagram.getRelationships() != null ? diagram.getRelationships() : List.of());
        sanitisedDiagram.put("enabledFeatures", diagram.getEnabledFeatures() != null ? diagram.getEnabledFeatures() : Map.of());
        data.put("diagram", sanitisedDiagram);

        int count = diagram.getEntities() != null ? diagram.getEntities().size() : 0;
        return McpToolExecutionResult.of(
                "Loaded template '" + templateId + "' (" + count + " entities).",
                data
        );
    }
}
