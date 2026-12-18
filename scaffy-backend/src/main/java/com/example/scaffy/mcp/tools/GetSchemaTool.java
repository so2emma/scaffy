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
import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.EntityDto;
import com.example.scaffy.model.Project;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

import java.util.*;

@Component
@RequiredArgsConstructor
public class GetSchemaTool implements McpToolHandler {

    private final McpProjectQueryService projectQueryService;
    private final McpRevisionHelper revisionHelper;
    private final McpCursorCodec cursorCodec;
    private final McpProperties properties;

    @Override
    public String name() { return "get_schema"; }

    @Override
    public String title() { return "Get Project Schema"; }

    @Override
    public String description() {
        return "Read entity definitions, attributes, validations, enums, and related relationship edges for a saved project.";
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
                    "projectId": { "type": "string", "format": "uuid" },
                    "revision": { "type": "string", "maxLength": 64 },
                    "entityName": { "type": "string", "maxLength": 120 },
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
        UUID projectId = parseUuid(arguments.get("projectId"));
        String expectedRevision = arguments.get("revision") != null ? String.valueOf(arguments.get("revision")).trim() : null;
        String entityName = arguments.get("entityName") != null ? String.valueOf(arguments.get("entityName")).trim() : null;
        String cursor = arguments.get("cursor") != null ? String.valueOf(arguments.get("cursor")) : null;
        int limit = resolveLimit(arguments.get("limit"));

        Project project = projectQueryService.getOwnedProjectReadOnly(caller.userId(), projectId);
        String currentRevision = revisionHelper.revisionOf(project);
        if (expectedRevision != null && !expectedRevision.isBlank() && !expectedRevision.equals(currentRevision)) {
            throw McpDomainException.revisionConflict(
                    "Project revision mismatch. Reload the project before reading with a pinned revision.",
                    currentRevision);
        }

        DiagramDto diagram = projectQueryService.parseDiagramSafely(project);
        McpProjectQueryService.ParsedWorkflows wf = projectQueryService.parseWorkflowsDefensively(project);

        List<EntityDto> entities = diagram.getEntities();
        if (entityName != null && !entityName.isBlank()) {
            entities = entities.stream()
                    .filter(e -> e.getName() != null && e.getName().equalsIgnoreCase(entityName))
                    .toList();
            if (entities.isEmpty()) {
                throw McpDomainException.notFound("Entity not found: " + entityName);
            }
        }

        String filterKey = "schema|" + projectId + "|" + currentRevision + "|" + (entityName != null ? entityName.toLowerCase(Locale.ROOT) : "");
        int offset = cursorCodec.decode(cursor, caller.userId(), filterKey);
        int end = Math.min(offset + limit, entities.size());

        List<Map<String, Object>> pageItems = offset >= entities.size() ? List.of() :
                entities.subList(offset, end).stream()
                        .map(e -> projectQueryService.toEntityProjection(e, diagram.getRelationships()))
                        .toList();

        String nextCursor = end < entities.size() ? cursorCodec.encode(caller.userId(), filterKey, end) : null;

        Map<String, Object> data = new LinkedHashMap<>();
        data.put("projectId", project.getId().toString());
        data.put("projectName", diagram.getProjectName());
        data.put("basePackage", diagram.getBasePackage());
        data.put("targetFramework", diagram.getTargetFramework());
        data.put("revision", currentRevision);
        data.put("entities", pageItems);
        data.put("relationships", diagram.getRelationships());
        data.put("totalEntities", entities.size());
        data.put("nextCursor", nextCursor);

        return McpToolExecutionResult.of(
                "Returned " + pageItems.size() + " entity definition(s) for '" + project.getName() + "'.",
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
