package com.example.scaffy.mcp.tools;

import com.example.scaffy.mcp.config.McpProperties;
import com.example.scaffy.mcp.protocol.McpDomainException;
import com.example.scaffy.mcp.registry.McpFeatureGate;
import com.example.scaffy.mcp.registry.McpToolExecutionResult;
import com.example.scaffy.mcp.registry.McpToolHandler;
import com.example.scaffy.mcp.security.McpCallerContext;
import com.example.scaffy.mcp.service.McpCursorCodec;
import com.example.scaffy.mcp.service.McpProjectQueryService;
import com.example.scaffy.mcp.service.McpRevisionHelper;
import com.example.scaffy.model.Project;
import com.example.scaffy.model.ProjectVersion;
import com.example.scaffy.repository.ProjectVersionRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

import java.util.*;

@Component
@RequiredArgsConstructor
public class ListProjectVersionsTool implements McpToolHandler {

    private final McpProjectQueryService projectQueryService;
    private final ProjectVersionRepository versionRepository;
    private final McpRevisionHelper revisionHelper;
    private final McpCursorCodec cursorCodec;
    private final McpProperties properties;

    @Override
    public String name() { return "list_project_versions"; }

    @Override
    public String title() { return "List Project Version History"; }

    @Override
    public String description() {
        return "List saved version snapshot numbers, timestamps, and notes for an owned project.";
    }

    @Override
    public String requiredScope() { return "projects:read"; }

    @Override
    public McpFeatureGate featureGate() { return McpFeatureGate.PROPOSALS; }

    @Override
    public String inputSchemaJson() {
        return """
                {
                  "type": "object",
                  "properties": {
                    "projectId": { "type": "string", "format": "uuid" },
                    "cursor": { "type": "string", "maxLength": 256 },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 100 }
                  },
                  "required": ["projectId"],
                  "additionalProperties": false
                }
                """;
    }

    @Override
    public McpToolExecutionResult execute(McpCallerContext caller, Map<String, Object> arguments) {
        UUID projectId;
        try {
            projectId = UUID.fromString(String.valueOf(arguments.get("projectId")));
        } catch (Exception e) {
            throw McpDomainException.invalidDesign("Invalid projectId UUID.", "projectId");
        }
        Project project = projectQueryService.getOwnedProjectReadOnly(caller.userId(), projectId);
        String revision = revisionHelper.revisionOf(project);

        String cursor = arguments.get("cursor") != null ? String.valueOf(arguments.get("cursor")) : null;
        int limit = arguments.get("limit") instanceof Number n
                ? Math.min(Math.max(1, n.intValue()), properties.getLimits().getMaxPageLimit())
                : properties.getLimits().getDefaultPageLimit();

        String filterKey = "versions|" + projectId;
        int offset = cursorCodec.decode(cursor, caller.userId(), filterKey);
        List<ProjectVersion> all = versionRepository.findByProjectIdOrderByVersionNumberDesc(projectId);
        int end = Math.min(offset + limit, all.size());

        List<Map<String, Object>> pageItems = offset >= all.size() ? List.of() :
                all.subList(offset, end).stream().map(v -> {
                    Map<String, Object> m = new LinkedHashMap<>();
                    m.put("versionNumber", v.getVersionNumber());
                    m.put("note", v.getNote());
                    m.put("hasWorkflows", v.getWorkflowsJson() != null && !v.getWorkflowsJson().isBlank());
                    m.put("createdAt", McpProjectQueryService.formatIso(v.getCreatedAt()));
                    return m;
                }).toList();

        String nextCursor = end < all.size() ? cursorCodec.encode(caller.userId(), filterKey, end) : null;
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("projectId", projectId.toString());
        data.put("revision", revision);
        data.put("versions", pageItems);
        data.put("totalCount", all.size());
        data.put("nextCursor", nextCursor);

        return McpToolExecutionResult.of(
                "Returned " + pageItems.size() + " of " + all.size() + " version snapshot(s).",
                data,
                revision,
                List.of(),
                projectId
        );
    }
}
