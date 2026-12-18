package com.example.scaffy.mcp.tools;

import com.example.scaffy.mcp.config.McpProperties;
import com.example.scaffy.mcp.protocol.McpDomainException;
import com.example.scaffy.mcp.registry.McpFeatureGate;
import com.example.scaffy.mcp.registry.McpToolExecutionResult;
import com.example.scaffy.mcp.registry.McpToolHandler;
import com.example.scaffy.mcp.security.McpCallerContext;
import com.example.scaffy.mcp.service.McpCursorCodec;
import com.example.scaffy.mcp.service.McpPolicyService;
import com.example.scaffy.mcp.service.McpProjectQueryService;
import com.example.scaffy.mcp.service.McpRevisionHelper;
import com.example.scaffy.model.Project;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

import java.util.*;

@Component
@RequiredArgsConstructor
public class ListServicesTool implements McpToolHandler {

    private final McpPolicyService policyService;
    private final McpProjectQueryService projectQueryService;
    private final McpRevisionHelper revisionHelper;
    private final McpCursorCodec cursorCodec;
    private final McpProperties properties;

    @Override
    public String name() { return "list_services"; }

    @Override
    public String title() { return "List Project Services"; }

    @Override
    public String description() {
        return "List saved services, enabled flags, method summaries, and referenced entities (redacted of secrets) for a pinned project revision.";
    }

    @Override
    public String requiredScope() { return "services:read"; }

    @Override
    public McpFeatureGate featureGate() { return McpFeatureGate.READS; }

    @Override
    public String inputSchemaJson() {
        return """
                {
                  "type": "object",
                  "properties": {
                    "projectId": { "type": "string", "format": "uuid" },
                    "revision": { "type": "string", "minLength": 1, "maxLength": 64 },
                    "cursor": { "type": "string", "maxLength": 256 },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 100 }
                  },
                  "required": ["projectId", "revision"],
                  "additionalProperties": false
                }
                """;
    }

    @Override
    public McpToolExecutionResult execute(McpCallerContext caller, Map<String, Object> arguments) {
        policyService.requireScope(caller, "projects:read");
        UUID projectId = parseUuid(arguments.get("projectId"));
        String expectedRevision = String.valueOf(arguments.get("revision")).trim();
        String cursor = arguments.get("cursor") != null ? String.valueOf(arguments.get("cursor")) : null;
        int limit = resolveLimit(arguments.get("limit"));

        Project project = projectQueryService.getOwnedProjectReadOnly(caller.userId(), projectId);
        String currentRevision = revisionHelper.revisionOf(project);
        if (!expectedRevision.equals(currentRevision)) {
            throw McpDomainException.revisionConflict(
                    "Project revision mismatch. Reload the project before listing services.",
                    currentRevision);
        }

        McpProjectQueryService.ParsedWorkflows wf = projectQueryService.parseWorkflowsDefensively(project);
        List<Map<String, Object>> allServices = wf.servicesSummary();

        String filterKey = "services|" + projectId + "|" + currentRevision;
        int offset = cursorCodec.decode(cursor, caller.userId(), filterKey);
        int end = Math.min(offset + limit, allServices.size());
        List<Map<String, Object>> pageItems = offset >= allServices.size() ? List.of() : allServices.subList(offset, end);
        String nextCursor = end < allServices.size() ? cursorCodec.encode(caller.userId(), filterKey, end) : null;

        Map<String, Object> data = new LinkedHashMap<>();
        data.put("projectId", project.getId().toString());
        data.put("revision", currentRevision);
        data.put("workflowsStatus", wf.status().name());
        data.put("services", pageItems);
        data.put("totalCount", allServices.size());
        data.put("nextCursor", nextCursor);

        return McpToolExecutionResult.of(
                "Returned " + pageItems.size() + " of " + allServices.size() + " service(s) (status=" + wf.status() + ").",
                data,
                currentRevision,
                wf.warnings(),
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

    private int resolveLimit(Object raw) {
        int def = properties.getLimits().getDefaultPageLimit();
        int max = properties.getLimits().getMaxPageLimit();
        if (raw instanceof Number n) {
            return Math.min(Math.max(1, n.intValue()), max);
        }
        return def;
    }
}
