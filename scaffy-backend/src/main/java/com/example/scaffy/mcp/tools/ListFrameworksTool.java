package com.example.scaffy.mcp.tools;

import com.example.scaffy.mcp.registry.McpFeatureGate;
import com.example.scaffy.mcp.registry.McpToolExecutionResult;
import com.example.scaffy.mcp.registry.McpToolHandler;
import com.example.scaffy.mcp.security.McpCallerContext;
import com.example.scaffy.model.FrameworkDescriptor;
import com.example.scaffy.service.CodeGeneratorService;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

@Component
@RequiredArgsConstructor
public class ListFrameworksTool implements McpToolHandler {

    private final CodeGeneratorService codeGeneratorService;

    @Override
    public String name() {
        return "list_frameworks";
    }

    @Override
    public String title() {
        return "List Supported Frameworks";
    }

    @Override
    public String description() {
        return "List all target backend frameworks supported by Scaffy, including IDs, display names, languages, and visual workflow support flags.";
    }

    @Override
    public String requiredScope() {
        return "catalogue:read";
    }

    @Override
    public McpFeatureGate featureGate() {
        return McpFeatureGate.READS;
    }

    @Override
    public String inputSchemaJson() {
        return """
                {
                  "type": "object",
                  "properties": {},
                  "additionalProperties": false
                }
                """;
    }

    @Override
    public McpToolExecutionResult execute(McpCallerContext caller, Map<String, Object> arguments) {
        List<FrameworkDescriptor> frameworks = codeGeneratorService.getAvailableFrameworks();
        List<Map<String, Object>> items = frameworks.stream().map(fw -> {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("id", fw.frameworkId());
            m.put("displayName", fw.displayName());
            m.put("language", fw.language());
            m.put("description", fw.description());
            m.put("supportsVisualWorkflows", "SPRING_BOOT".equalsIgnoreCase(fw.frameworkId()));
            m.put("featureCount", fw.availableFeatures() != null ? fw.availableFeatures().size() : 0);
            return m;
        }).toList();

        return McpToolExecutionResult.of(
                "Found " + items.size() + " supported frameworks.",
                Map.of("frameworks", items)
        );
    }
}
