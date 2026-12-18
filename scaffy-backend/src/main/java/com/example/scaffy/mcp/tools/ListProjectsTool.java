package com.example.scaffy.mcp.tools;

import com.example.scaffy.mcp.config.McpProperties;
import com.example.scaffy.mcp.registry.McpFeatureGate;
import com.example.scaffy.mcp.registry.McpToolExecutionResult;
import com.example.scaffy.mcp.registry.McpToolHandler;
import com.example.scaffy.mcp.security.McpCallerContext;
import com.example.scaffy.mcp.service.McpCursorCodec;
import com.example.scaffy.mcp.service.McpProjectQueryService;
import com.example.scaffy.model.Project;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

import java.util.*;

@Component
@RequiredArgsConstructor
public class ListProjectsTool implements McpToolHandler {

    private final McpProjectQueryService projectQueryService;
    private final McpCursorCodec cursorCodec;
    private final McpProperties properties;

    @Override
    public String name() { return "list_projects"; }

    @Override
    public String title() { return "List Saved Projects"; }

    @Override
    public String description() {
        return "List saved Scaffy projects owned by the authenticated user, with optional text search and cursor pagination.";
    }

    @Override
    public String requiredScope() { return "projects:read"; }

    @Override
    public McpFeatureGate featureGate() { return McpFeatureGate.READS; }

    @Override
    public String inputSchemaJson() {
        return """
                {
                  "type": "object",
                  "properties": {
                    "query": { "type": "string", "maxLength": 200 },
                    "cursor": { "type": "string", "maxLength": 256 },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 100 }
                  },
                  "additionalProperties": false
                }
                """;
    }

    @Override
    public McpToolExecutionResult execute(McpCallerContext caller, Map<String, Object> arguments) {
        String query = arguments.get("query") != null ? String.valueOf(arguments.get("query")).trim() : null;
        String cursor = arguments.get("cursor") != null ? String.valueOf(arguments.get("cursor")) : null;
        int limit = resolveLimit(arguments.get("limit"));

        String filterKey = "projects|" + (query != null ? query.toLowerCase(Locale.ROOT) : "");
        int offset = cursorCodec.decode(cursor, caller.userId(), filterKey);

        List<Project> owned = projectQueryService.listOwnedProjects(caller.userId(), query);
        int end = Math.min(offset + limit, owned.size());
        List<Map<String, Object>> pageItems = offset >= owned.size() ? List.of() :
                owned.subList(offset, end).stream()
                        .map(projectQueryService::toProjectSummary)
                        .toList();

        String nextCursor = end < owned.size() ? cursorCodec.encode(caller.userId(), filterKey, end) : null;
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("projects", pageItems);
        data.put("totalCount", owned.size());
        data.put("nextCursor", nextCursor);

        return McpToolExecutionResult.of(
                "Returned " + pageItems.size() + " of " + owned.size() + " project(s).",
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
