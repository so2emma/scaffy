package com.example.scaffy.mcp.tools;

import com.example.scaffy.mcp.registry.McpFeatureGate;
import com.example.scaffy.mcp.registry.McpToolExecutionResult;
import com.example.scaffy.mcp.registry.McpToolHandler;
import com.example.scaffy.mcp.security.McpCallerContext;
import com.example.scaffy.mcp.service.McpStepCatalogueService;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

@Component
@RequiredArgsConstructor
public class ListStepTypesTool implements McpToolHandler {

    private final McpStepCatalogueService catalogue;

    @Override
    public String name() { return "list_step_types"; }

    @Override
    public String title() { return "List Workflow Step Types"; }

    @Override
    public String description() {
        return "List supported visual workflow step kinds, categories, output handle IDs, and edit/simulation/export capabilities.";
    }

    @Override
    public String requiredScope() { return "catalogue:read"; }

    @Override
    public McpFeatureGate featureGate() { return McpFeatureGate.WORKFLOWS; }

    @Override
    public String inputSchemaJson() {
        return """
                {
                  "type": "object",
                  "properties": {
                    "frameworkId": { "type": "string", "minLength": 1, "maxLength": 64 },
                    "category": { "type": "string", "enum": ["trigger", "data", "logic", "control", "integration"] }
                  },
                  "required": ["frameworkId"],
                  "additionalProperties": false
                }
                """;
    }

    @Override
    public McpToolExecutionResult execute(McpCallerContext caller, Map<String, Object> arguments) {
        String frameworkId = String.valueOf(arguments.get("frameworkId")).trim();
        String category = arguments.get("category") != null ? String.valueOf(arguments.get("category")) : null;
        boolean springBoot = "SPRING_BOOT".equalsIgnoreCase(frameworkId);

        List<Map<String, Object>> steps = catalogue.listAll(category).stream().map(d -> {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("kind", d.kind());
            m.put("category", d.category());
            m.put("label", d.label());
            m.put("outputHandles", d.outputHandles());
            m.put("editable", d.editable());
            m.put("simulatable", d.simulatable());
            m.put("exportable", springBoot && d.exportableSpringBoot());
            return m;
        }).toList();

        Map<String, Object> data = new LinkedHashMap<>();
        data.put("catalogueVersion", McpStepCatalogueService.CATALOGUE_VERSION);
        data.put("frameworkId", frameworkId);
        data.put("supportsExport", springBoot);
        data.put("stepTypes", steps);

        return McpToolExecutionResult.of(
                "Returned " + steps.size() + " step type(s) for " + frameworkId + ".",
                data
        );
    }
}
