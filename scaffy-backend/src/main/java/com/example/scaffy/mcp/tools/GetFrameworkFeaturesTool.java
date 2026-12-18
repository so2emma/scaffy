package com.example.scaffy.mcp.tools;

import com.example.scaffy.mcp.protocol.McpDomainException;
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
public class GetFrameworkFeaturesTool implements McpToolHandler {

    private final CodeGeneratorService codeGeneratorService;

    @Override
    public String name() { return "get_framework_features"; }

    @Override
    public String title() { return "Get Framework Features"; }

    @Override
    public String description() {
        return "Get default feature toggles, allowed feature flags, and visual workflow capabilities for a target framework.";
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
                    "frameworkId": {
                      "type": "string",
                      "minLength": 1,
                      "maxLength": 64,
                      "description": "Framework identifier (e.g. SPRING_BOOT, EXPRESS, FASTAPI, NESTJS, DJANGO)."
                    }
                  },
                  "required": ["frameworkId"],
                  "additionalProperties": false
                }
                """;
    }

    @Override
    public McpToolExecutionResult execute(McpCallerContext caller, Map<String, Object> arguments) {
        String frameworkId = String.valueOf(arguments.get("frameworkId")).trim();
        FrameworkDescriptor fw = codeGeneratorService.getAvailableFrameworks().stream()
                .filter(f -> f.frameworkId().equalsIgnoreCase(frameworkId))
                .findFirst()
                .orElseThrow(() -> McpDomainException.notFound("Framework not found: " + frameworkId));

        boolean supportsWorkflows = "SPRING_BOOT".equalsIgnoreCase(fw.frameworkId());
        List<Map<String, Object>> features = fw.availableFeatures() == null ? List.of() :
                fw.availableFeatures().stream().map(f -> {
                    Map<String, Object> fm = new LinkedHashMap<>();
                    fm.put("id", f.id());
                    fm.put("label", f.label());
                    fm.put("description", f.description());
                    fm.put("enabledByDefault", f.enabledByDefault());
                    return fm;
                }).toList();

        Map<String, Object> data = new LinkedHashMap<>();
        data.put("frameworkId", fw.frameworkId());
        data.put("displayName", fw.displayName());
        data.put("language", fw.language());
        data.put("features", features);
        data.put("supportsVisualWorkflows", supportsWorkflows);
        data.put("workflowLimitations", supportsWorkflows
                ? List.of()
                : List.of("Visual service workflows and state machines are only generated for SPRING_BOOT. Use schemaOnly=true to export ERD-only code for " + fw.frameworkId() + "."));

        return McpToolExecutionResult.of(
                fw.displayName() + " supports " + features.size() + " feature(s).",
                data
        );
    }
}
