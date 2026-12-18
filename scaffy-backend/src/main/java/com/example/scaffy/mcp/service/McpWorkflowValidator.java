package com.example.scaffy.mcp.service;

import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.EntityDto;
import com.fasterxml.jackson.databind.JsonNode;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

import java.util.*;
import java.util.stream.Collectors;

@Service
@RequiredArgsConstructor
public class McpWorkflowValidator {

    public record ValidationReport(
            boolean valid,
            List<String> reachableNodeIds,
            List<String> unreachableNodeIds,
            List<Map<String, Object>> findings
    ) {}

    private final McpStepCatalogueService catalogue;

    public ValidationReport validate(DiagramDto diagram, JsonNode workflowNode, Set<String> stateMachineIds) {
        List<Map<String, Object>> findings = new ArrayList<>();
        Set<String> entityNames = diagram.getEntities() == null ? Set.of() :
                diagram.getEntities().stream()
                        .map(EntityDto::getName)
                        .filter(Objects::nonNull)
                        .collect(Collectors.toSet());

        Map<String, JsonNode> nodesById = new LinkedHashMap<>();
        List<String> triggerIds = new ArrayList<>();

        JsonNode nodesArr = workflowNode.path("nodes");
        if (nodesArr.isArray()) {
            for (JsonNode n : nodesArr) {
                String id = n.path("id").asText("");
                if (id.isBlank()) {
                    findings.add(finding("ERROR", "NODE", "", "Node is missing an id."));
                    continue;
                }
                if (nodesById.containsKey(id)) {
                    findings.add(finding("ERROR", "NODE", id, "Duplicate node id: " + id));
                    continue;
                }
                nodesById.put(id, n);
                String kind = extractKind(n);
                if (catalogue.find(kind).isEmpty()) {
                    findings.add(finding("ERROR", "NODE", id, "Unsupported step kind: '" + kind + "'."));
                } else if (catalogue.isTrigger(kind)) {
                    triggerIds.add(id);
                }

                JsonNode cfg = extractConfig(n);
                String boundEntity = cfg.path("entity").asText("");
                if (!boundEntity.isBlank() && !entityNames.contains(boundEntity)) {
                    findings.add(finding("ERROR", "BINDING", id, "Referenced entity '" + boundEntity + "' does not exist in schema."));
                }
                if ("state.transition".equals(kind)) {
                    String smId = cfg.path("stateMachineId").asText("");
                    if (!smId.isBlank() && stateMachineIds != null && !stateMachineIds.contains(smId)) {
                        findings.add(finding("ERROR", "BINDING", id, "Referenced stateMachineId '" + smId + "' does not exist."));
                    }
                }
            }
        }

        if (triggerIds.isEmpty()) {
            findings.add(finding("ERROR", "GRAPH", "", "Workflow must contain an entry/trigger node."));
        }

        Map<String, List<String>> adj = new LinkedHashMap<>();
        JsonNode edgesArr = workflowNode.path("edges");
        if (edgesArr.isArray()) {
            for (JsonNode e : edgesArr) {
                String eid = e.path("id").asText("");
                String src = e.path("source").asText("");
                String tgt = e.path("target").asText("");
                String handle = e.path("sourceHandle").asText("next");

                if (!nodesById.containsKey(src)) {
                    findings.add(finding("ERROR", "EDGE", eid, "Edge source '" + src + "' does not exist."));
                    continue;
                }
                if (!nodesById.containsKey(tgt)) {
                    findings.add(finding("ERROR", "EDGE", eid, "Edge target '" + tgt + "' does not exist."));
                    continue;
                }
                String srcKind = extractKind(nodesById.get(src));
                if (!catalogue.isValidHandle(srcKind, handle)) {
                    findings.add(finding("ERROR", "EDGE", eid,
                            "Invalid sourceHandle '" + handle + "' for step kind '" + srcKind + "'."));
                }
                adj.computeIfAbsent(src, k -> new ArrayList<>()).add(tgt);
            }
        }

        // BFS reachability from trigger nodes
        Set<String> reachable = new LinkedHashSet<>();
        Deque<String> queue = new ArrayDeque<>(triggerIds);
        while (!queue.isEmpty()) {
            String cur = queue.poll();
            if (!reachable.add(cur)) continue;
            for (String next : adj.getOrDefault(cur, List.of())) {
                if (!reachable.contains(next)) queue.add(next);
            }
        }
        List<String> unreachable = nodesById.keySet().stream()
                .filter(id -> !reachable.contains(id))
                .toList();
        for (String u : unreachable) {
            findings.add(finding("WARNING", "GRAPH", u, "Step '" + u + "' is unreachable from entry."));
        }

        // Cycle detection (ignoring control.forEach back-edges)
        Set<String> visited = new HashSet<>();
        Set<String> stack = new HashSet<>();
        for (String start : triggerIds) {
            if (hasCycle(start, adj, nodesById, visited, stack)) {
                findings.add(finding("ERROR", "GRAPH", start, "Workflow graph contains an illegal cycle."));
                break;
            }
        }

        boolean valid = findings.stream().noneMatch(f -> "ERROR".equals(f.get("severity")));
        return new ValidationReport(valid, List.copyOf(reachable), unreachable, findings);
    }

    private boolean hasCycle(
            String node,
            Map<String, List<String>> adj,
            Map<String, JsonNode> nodesById,
            Set<String> visited,
            Set<String> stack) {
        if (stack.contains(node)) return true;
        if (visited.contains(node)) return false;
        visited.add(node);
        stack.add(node);
        for (String next : adj.getOrDefault(node, List.of())) {
            if (hasCycle(next, adj, nodesById, visited, stack)) return true;
        }
        stack.remove(node);
        return false;
    }

    private String extractKind(JsonNode node) {
        return node.has("data") ? node.path("data").path("kind").asText("") : node.path("kind").asText("");
    }

    private JsonNode extractConfig(JsonNode node) {
        return node.has("data") ? node.path("data").path("config") : node.path("config");
    }

    private Map<String, Object> finding(String severity, String category, String targetId, String message) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("severity", severity);
        m.put("category", category);
        m.put("targetId", targetId);
        m.put("message", message);
        return m;
    }
}
