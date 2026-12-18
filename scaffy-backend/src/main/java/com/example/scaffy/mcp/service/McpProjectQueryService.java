package com.example.scaffy.mcp.service;

import com.example.scaffy.mcp.protocol.McpDomainException;
import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.EntityDto;
import com.example.scaffy.model.Project;
import com.example.scaffy.model.RelationshipDto;
import com.example.scaffy.repository.ProjectRepository;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.*;

/**
 * Read-only, owner-filtered project query service for MCP.
 * Never mutates projects or updates lastAccessedAt.
 */
@Service
@RequiredArgsConstructor
public class McpProjectQueryService {

    public enum WorkflowsStatus {
        ABSENT,
        V5,
        LEGACY_ARRAY,
        DAMAGED
    }

    public record ParsedWorkflows(
            WorkflowsStatus status,
            JsonNode root,
            List<Map<String, Object>> servicesSummary,
            List<String> warnings
    ) {}

    private final ProjectRepository projectRepository;
    private final ObjectMapper objectMapper;
    private final McpRevisionHelper revisionHelper;
    private final McpRedactor redactor;

    @Transactional(readOnly = true)
    public List<Project> listOwnedProjects(UUID userId, String query) {
        List<Project> all = projectRepository.findByUserIdOrderByUpdatedAtDesc(userId);
        if (query == null || query.isBlank()) {
            return all;
        }
        String q = query.trim().toLowerCase(Locale.ROOT);
        return all.stream()
                .filter(p -> (p.getName() != null && p.getName().toLowerCase(Locale.ROOT).contains(q))
                        || (p.getDescription() != null && p.getDescription().toLowerCase(Locale.ROOT).contains(q))
                        || (p.getTargetFramework() != null && p.getTargetFramework().toLowerCase(Locale.ROOT).contains(q)))
                .toList();
    }

    @Transactional(readOnly = true)
    public Project getOwnedProjectReadOnly(UUID userId, UUID projectId) {
        return projectRepository.findByIdAndUserId(projectId, userId)
                .orElseThrow(() -> McpDomainException.notFound("Project not found."));
    }

    public DiagramDto parseDiagramSafely(Project project) {
        if (project.getDiagramJson() == null || project.getDiagramJson().isBlank()) {
            throw McpDomainException.unsupportedSnapshot("Saved project has empty diagramJson.");
        }
        try {
            DiagramDto dto = objectMapper.readValue(project.getDiagramJson(), DiagramDto.class);
            if (dto.getTargetFramework() == null || dto.getTargetFramework().isBlank()) {
                dto.setTargetFramework(project.getTargetFramework() != null ? project.getTargetFramework() : "SPRING_BOOT");
            }
            if (dto.getEntities() == null) {
                dto.setEntities(new ArrayList<>());
            }
            if (dto.getRelationships() == null) {
                dto.setRelationships(new ArrayList<>());
            }
            return dto;
        } catch (Exception ex) {
            throw McpDomainException.unsupportedSnapshot("Saved diagramJson could not be parsed.");
        }
    }

    public ParsedWorkflows parseWorkflowsDefensively(Project project) {
        String raw = project.getWorkflowsJson();
        if (raw == null || raw.isBlank()) {
            return new ParsedWorkflows(WorkflowsStatus.ABSENT, null, List.of(), List.of());
        }
        try {
            JsonNode root = objectMapper.readTree(raw);
            if (root.isArray()) {
                List<Map<String, Object>> legacySummaries = new ArrayList<>();
                for (JsonNode wf : root) {
                    Map<String, Object> item = new LinkedHashMap<>();
                    item.put("id", wf.path("id").asText(""));
                    item.put("name", wf.path("name").asText(""));
                    item.put("kind", "legacy");
                    if (wf.has("entityName") && !wf.get("entityName").isNull()) {
                        item.put("entityName", wf.get("entityName").asText());
                    }
                    item.put("enabled", wf.path("enabled").asBoolean(true));
                    legacySummaries.add(item);
                }
                return new ParsedWorkflows(
                        WorkflowsStatus.LEGACY_ARRAY,
                        root,
                        legacySummaries,
                        List.of("Saved workflows use legacy array format; analysis may be incomplete until migrated.")
                );
            }
            if (root.isObject() && root.has("workflows") && root.get("workflows").isArray()) {
                int version = root.path("version").asInt(5);
                List<String> warnings = new ArrayList<>();
                if (version > 5) {
                    warnings.add("Saved workflows envelope version " + version + " is newer than supported version 5.");
                }
                Map<String, List<Map<String, Object>>> opsByService = new LinkedHashMap<>();
                for (JsonNode wf : root.path("workflows")) {
                    String svcId = wf.path("serviceId").asText("");
                    Map<String, Object> opSummary = new LinkedHashMap<>();
                    opSummary.put("id", wf.path("id").asText(""));
                    opSummary.put("name", wf.path("name").asText(""));
                    opSummary.put("methodName", wf.path("methodName").asText(wf.path("name").asText("")));
                    opSummary.put("enabled", wf.path("enabled").asBoolean(true));
                    opSummary.put("customized", wf.path("customized").asBoolean(false));
                    if (wf.has("crudRole") && !wf.get("crudRole").isNull()) {
                        opSummary.put("crudRole", wf.get("crudRole").asText());
                    }
                    if (wf.has("returnType") && !wf.get("returnType").isNull()) {
                        opSummary.put("returnType", wf.get("returnType").asText());
                    }
                    opSummary.put("nodeCount", wf.path("nodes").isArray() ? wf.path("nodes").size() : 0);
                    opSummary.put("edgeCount", wf.path("edges").isArray() ? wf.path("edges").size() : 0);
                    if (wf.has("backgroundJob") && !wf.get("backgroundJob").isNull()) {
                        opSummary.put("backgroundJob", redactor.redactObject(objectMapper.convertValue(wf.get("backgroundJob"), Object.class)));
                    }
                    // Extract referenced entities from nodes
                    Set<String> refEntities = new LinkedHashSet<>();
                    if (wf.path("nodes").isArray()) {
                        for (JsonNode n : wf.path("nodes")) {
                            String entityRef = n.path("data").path("config").path("entity").asText("");
                            if (!entityRef.isBlank()) refEntities.add(entityRef);
                        }
                    }
                    opSummary.put("referencedEntities", List.copyOf(refEntities));
                    opsByService.computeIfAbsent(svcId, k -> new ArrayList<>()).add(opSummary);
                }

                List<Map<String, Object>> services = new ArrayList<>();
                if (root.has("services") && root.get("services").isArray()) {
                    for (JsonNode svc : root.get("services")) {
                        String id = svc.path("id").asText("");
                        Map<String, Object> s = new LinkedHashMap<>();
                        s.put("id", id);
                        s.put("name", svc.path("name").asText(""));
                        s.put("kind", svc.path("kind").asText("entity"));
                        if (svc.has("entityName") && !svc.get("entityName").isNull()) {
                            s.put("entityName", svc.get("entityName").asText());
                        }
                        if (svc.has("basePath") && !svc.get("basePath").isNull()) {
                            s.put("basePath", svc.get("basePath").asText());
                        }
                        s.put("enabled", svc.path("enabled").asBoolean(true));
                        List<Map<String, Object>> ops = opsByService.getOrDefault(id, List.of());
                        s.put("operationCount", ops.size());
                        s.put("operations", ops);
                        services.add(s);
                    }
                }
                return new ParsedWorkflows(WorkflowsStatus.V5, root, services, warnings);
            }
            return new ParsedWorkflows(
                    WorkflowsStatus.DAMAGED,
                    null,
                    List.of(),
                    List.of("Saved workflowsJson has unrecognized structure; schema read is available but services could not be parsed.")
            );
        } catch (Exception ex) {
            return new ParsedWorkflows(
                    WorkflowsStatus.DAMAGED,
                    null,
                    List.of(),
                    List.of("Saved workflowsJson is malformed JSON; schema read is available but services could not be parsed.")
            );
        }
    }

    public Map<String, Object> toProjectSummary(Project project) {
        Map<String, Object> map = new LinkedHashMap<>();
        map.put("projectId", project.getId().toString());
        map.put("name", project.getName());
        map.put("description", project.getDescription());
        map.put("targetFramework", project.getTargetFramework() != null ? project.getTargetFramework() : "SPRING_BOOT");
        map.put("entityCount", project.getEntityCount() != null ? project.getEntityCount() : 0);
        map.put("revision", revisionHelper.revisionOf(project));
        map.put("updatedAt", formatIso(project.getUpdatedAt()));
        map.put("createdAt", formatIso(project.getCreatedAt()));
        return map;
    }

    public Map<String, Object> toEntityProjection(EntityDto entity, List<RelationshipDto> allRelationships) {
        Map<String, Object> map = new LinkedHashMap<>();
        map.put("name", entity.getName());
        if (entity.getTableName() != null) map.put("tableName", entity.getTableName());
        map.put("softDelete", entity.isSoftDelete());
        map.put("attributes", entity.getAttributes() != null ? entity.getAttributes() : List.of());

        List<Map<String, Object>> related = new ArrayList<>();
        if (allRelationships != null) {
            for (int i = 0; i < allRelationships.size(); i++) {
                RelationshipDto r = allRelationships.get(i);
                boolean isFrom = entity.getName() != null && entity.getName().equalsIgnoreCase(r.getFrom());
                boolean isTo = entity.getName() != null && entity.getName().equalsIgnoreCase(r.getTo());
                if (isFrom || isTo) {
                    Map<String, Object> relView = new LinkedHashMap<>();
                    relView.put("edgeIndex", i);
                    relView.put("direction", isFrom ? "OUTGOING" : "INCOMING");
                    relView.put("from", r.getFrom());
                    relView.put("to", r.getTo());
                    relView.put("type", r.getType());
                    relView.put("fromField", r.getFromField());
                    relView.put("toField", r.getToField());
                    relView.put("fromNullable", r.getFromNullable());
                    relView.put("toNullable", r.getToNullable());
                    relView.put("cascade", r.getCascade());
                    relView.put("joinTable", r.getJoinTable());
                    related.add(relView);
                }
            }
        }
        map.put("relatedEdges", related);
        return map;
    }

    public static String formatIso(java.time.OffsetDateTime ts) {
        if (ts == null) return null;
        return ts.withOffsetSameInstant(ZoneOffset.UTC).format(DateTimeFormatter.ISO_OFFSET_DATE_TIME);
    }
}
