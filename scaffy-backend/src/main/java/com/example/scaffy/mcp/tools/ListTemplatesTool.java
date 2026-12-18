package com.example.scaffy.mcp.tools;

import com.example.scaffy.mcp.config.McpProperties;
import com.example.scaffy.mcp.registry.McpFeatureGate;
import com.example.scaffy.mcp.registry.McpToolExecutionResult;
import com.example.scaffy.mcp.registry.McpToolHandler;
import com.example.scaffy.mcp.security.McpCallerContext;
import com.example.scaffy.mcp.service.McpCursorCodec;
import com.example.scaffy.model.TemplateDescriptor;
import com.example.scaffy.service.TemplateService;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

import java.util.*;

@Component
@RequiredArgsConstructor
public class ListTemplatesTool implements McpToolHandler {

    private final TemplateService templateService;
    private final McpCursorCodec cursorCodec;
    private final McpProperties properties;

    @Override
    public String name() { return "list_templates"; }

    @Override
    public String title() { return "List Built-in Templates"; }

    @Override
    public String description() {
        return "List built-in starter templates with metadata, IDs, categories, and entity counts.";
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
                    "category": { "type": "string", "maxLength": 100 },
                    "cursor": { "type": "string", "maxLength": 256 },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 100 }
                  },
                  "additionalProperties": false
                }
                """;
    }

    @Override
    public McpToolExecutionResult execute(McpCallerContext caller, Map<String, Object> arguments) {
        String category = arguments.get("category") != null ? String.valueOf(arguments.get("category")).trim() : null;
        String cursor = arguments.get("cursor") != null ? String.valueOf(arguments.get("cursor")) : null;
        int limit = resolveLimit(arguments.get("limit"));

        String filterKey = "templates|" + (category != null ? category.toLowerCase(Locale.ROOT) : "");
        int offset = cursorCodec.decode(cursor, caller.userId(), filterKey);

        List<TemplateDescriptor> filtered = templateService.getAvailableTemplates().stream()
                .filter(t -> category == null || category.isBlank()
                        || (t.getCategory() != null && t.getCategory().equalsIgnoreCase(category)))
                .sorted(Comparator.comparing(TemplateDescriptor::getId))
                .toList();

        int end = Math.min(offset + limit, filtered.size());
        List<Map<String, Object>> pageItems = offset >= filtered.size() ? List.of() :
                filtered.subList(offset, end).stream().map(t -> {
                    Map<String, Object> m = new LinkedHashMap<>();
                    m.put("id", t.getId());
                    m.put("name", t.getName());
                    m.put("description", t.getDescription());
                    m.put("category", t.getCategory());
                    m.put("entityCount", t.getEntityCount());
                    return m;
                }).toList();

        String nextCursor = end < filtered.size() ? cursorCodec.encode(caller.userId(), filterKey, end) : null;
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("templates", pageItems);
        data.put("totalCount", filtered.size());
        data.put("nextCursor", nextCursor);

        return McpToolExecutionResult.of(
                "Returned " + pageItems.size() + " of " + filtered.size() + " template(s).",
                data
        );
    }

    private int resolveLimit(Object raw) {
        int def = properties.getLimits().getDefaultPageLimit();
        int max = properties.getLimits().getMaxPageLimit();
        if (raw instanceof Number n) {
            return Math.min(Math.max(1, n.intValue()), max);
        }
        return def;
    }
}
