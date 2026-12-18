package com.example.scaffy.mcp.service;

import com.example.scaffy.mcp.config.McpProperties;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

import java.math.BigDecimal;
import java.util.*;

/**
 * Pure, deterministic, side-effect-free workflow simulator for MCP.
 * Never touches any real database or external network; uses caller-supplied sampleData and stubs.
 */
@Service
@RequiredArgsConstructor
public class McpWorkflowSimulator {

    private final McpStepCatalogueService catalogue;
    private final McpProperties properties;
    private final ObjectMapper objectMapper;

    @SuppressWarnings("unchecked")
    public Map<String, Object> simulate(
            JsonNode workflowNode,
            JsonNode stateMachinesNode,
            Map<String, Object> inputs,
            Map<String, List<Map<String, Object>>> sampleData,
            Map<String, Object> stubs) {

        int maxSteps = properties.getLimits().getMaxSimSteps();
        int maxLoops = properties.getLimits().getMaxSimLoopIterations();

        // Deep-copy sample data so caller input is never mutated
        Map<String, List<Map<String, Object>>> mockDb = new LinkedHashMap<>();
        if (sampleData != null) {
            for (var e : sampleData.entrySet()) {
                List<Map<String, Object>> copyList = new ArrayList<>();
                if (e.getValue() != null) {
                    for (Map<String, Object> row : e.getValue()) {
                        copyList.add(new LinkedHashMap<>(row));
                    }
                }
                mockDb.put(e.getKey(), copyList);
            }
        }

        Map<String, JsonNode> nodesById = new LinkedHashMap<>();
        String entryId = null;
        for (JsonNode n : workflowNode.path("nodes")) {
            String id = n.path("id").asText("");
            nodesById.put(id, n);
            String kind = extractKind(n);
            if (entryId == null && catalogue.isTrigger(kind)) {
                entryId = id;
            }
        }

        // Map (sourceId, handle) -> targetId
        Map<String, Map<String, String>> outgoing = new LinkedHashMap<>();
        for (JsonNode e : workflowNode.path("edges")) {
            String src = e.path("source").asText("");
            String handle = e.path("sourceHandle").asText("next");
            if ("out".equals(handle)) handle = "next";
            String tgt = e.path("target").asText("");
            outgoing.computeIfAbsent(src, k -> new LinkedHashMap<>()).put(handle, tgt);
        }

        Map<String, Object> vars = new LinkedHashMap<>();
        if (inputs != null) {
            vars.putAll(inputs);
            vars.put("input", new LinkedHashMap<>(inputs));
        }

        List<String> visitedNodeIds = new ArrayList<>();
        List<Map<String, Object>> trace = new ArrayList<>();
        List<Map<String, Object>> mockChanges = new ArrayList<>();
        Object returnValue = null;
        Map<String, Object> thrownError = null;
        boolean completed = true;
        String stoppedReason = "COMPLETED";

        String currentId = entryId;
        int steps = 0;

        while (currentId != null) {
            if (steps >= maxSteps) {
                completed = false;
                stoppedReason = "STEP_LIMIT_EXCEEDED";
                break;
            }
            JsonNode node = nodesById.get(currentId);
            if (node == null) {
                completed = false;
                stoppedReason = "MISSING_NODE";
                break;
            }
            steps++;
            visitedNodeIds.add(currentId);

            String kind = extractKind(node);
            JsonNode cfg = extractConfig(node);
            String nextHandle = "next";
            Map<String, Object> traceEntry = new LinkedHashMap<>();
            traceEntry.put("step", steps);
            traceEntry.put("nodeId", currentId);
            traceEntry.put("kind", kind);

            switch (kind) {
                case "entry.method", "trigger.manual", "trigger.schedule", "trigger.entity", "trigger.webhook" -> {
                    traceEntry.put("outcome", "TRIGGERED");
                }
                case "data.find" -> {
                    String entity = cfg.path("entity").asText("");
                    String outVar = cfg.path("output").asText("found");
                    List<Map<String, Object>> rows = mockDb.getOrDefault(entity, List.of());
                    List<Map<String, Object>> matched = filterRows(rows, cfg.path("filters"), vars);
                    boolean single = "one".equalsIgnoreCase(cfg.path("mode").asText("one"))
                            || cfg.path("single").asBoolean(false);
                    Object val = single ? (matched.isEmpty() ? null : matched.get(0)) : matched;
                    vars.put(outVar, val);
                    traceEntry.put("outputVar", outVar);
                    traceEntry.put("matchCount", matched.size());
                }
                case "data.create", "data.save" -> {
                    String entity = cfg.path("entity").asText("");
                    String outVar = cfg.path("output").asText("created");
                    Map<String, Object> record = new LinkedHashMap<>();
                    record.put("id", mockDb.getOrDefault(entity, List.of()).size() + 1L);
                    applyAssignments(record, cfg.path("assignments"), vars);
                    mockDb.computeIfAbsent(entity, k -> new ArrayList<>()).add(record);
                    vars.put(outVar, record);
                    mockChanges.add(Map.of("op", "CREATE", "entity", entity, "record", new LinkedHashMap<>(record)));
                    traceEntry.put("outputVar", outVar);
                }
                case "data.update" -> {
                    String entity = cfg.path("entity").asText("");
                    List<Map<String, Object>> rows = mockDb.getOrDefault(entity, List.of());
                    List<Map<String, Object>> matched = filterRows(rows, cfg.path("filters"), vars);
                    for (Map<String, Object> row : matched) {
                        applyAssignments(row, cfg.path("assignments"), vars);
                        mockChanges.add(Map.of("op", "UPDATE", "entity", entity, "record", new LinkedHashMap<>(row)));
                    }
                    traceEntry.put("updatedCount", matched.size());
                }
                case "data.delete" -> {
                    String entity = cfg.path("entity").asText("");
                    List<Map<String, Object>> rows = mockDb.getOrDefault(entity, new ArrayList<>());
                    List<Map<String, Object>> matched = filterRows(rows, cfg.path("filters"), vars);
                    rows.removeAll(matched);
                    for (Map<String, Object> row : matched) {
                        mockChanges.add(Map.of("op", "DELETE", "entity", entity, "record", new LinkedHashMap<>(row)));
                    }
                    traceEntry.put("deletedCount", matched.size());
                }
                case "logic.set" -> {
                    String varName = cfg.path("name").asText(cfg.path("output").asText("value"));
                    Object val = resolveValue(cfg.path("value").asText(""), vars);
                    vars.put(varName, val);
                    traceEntry.put("assigned", varName);
                }
                case "logic.math" -> {
                    String outVar = cfg.path("output").asText("result");
                    BigDecimal left = toDecimal(resolveValue(cfg.path("left").asText("0"), vars));
                    BigDecimal right = toDecimal(resolveValue(cfg.path("right").asText("0"), vars));
                    String op = cfg.path("operator").asText("add");
                    BigDecimal res = switch (op) {
                        case "sub", "-" -> left.subtract(right);
                        case "mul", "*" -> left.multiply(right);
                        case "div", "/" -> right.compareTo(BigDecimal.ZERO) == 0 ? BigDecimal.ZERO : left.divide(right, 4, java.math.RoundingMode.HALF_UP);
                        default -> left.add(right);
                    };
                    vars.put(outVar, res);
                    traceEntry.put("outputVar", outVar);
                    traceEntry.put("value", res);
                }
                case "logic.if" -> {
                    boolean passed = evaluateConditions(cfg.path("conditions"), vars);
                    nextHandle = passed ? "true" : "false";
                    traceEntry.put("branch", nextHandle);
                }
                case "control.return" -> {
                    String expr = cfg.path("value").asText(cfg.path("valueExpr").asText(""));
                    returnValue = expr.isBlank() ? null : resolveValue(expr, vars);
                    traceEntry.put("returned", true);
                    trace.add(traceEntry);
                    stoppedReason = "RETURNED";
                    currentId = null;
                    continue;
                }
                case "control.throw" -> {
                    String msg = interpolate(cfg.path("message").asText("Business rule violation"), vars);
                    int status = cfg.path("status").asInt(400);
                    thrownError = Map.of("status", status, "message", msg);
                    traceEntry.put("thrown", thrownError);
                    trace.add(traceEntry);
                    stoppedReason = "THROWN";
                    currentId = null;
                    continue;
                }
                case "control.stop" -> {
                    traceEntry.put("outcome", "STOPPED");
                    trace.add(traceEntry);
                    stoppedReason = "STOPPED";
                    currentId = null;
                    continue;
                }
                case "state.transition" -> {
                    String smId = cfg.path("stateMachineId").asText("");
                    String targetState = cfg.path("targetState").asText("");
                    String entityVar = cfg.path("entityVar").asText("entity");
                    Object targetObj = vars.get(entityVar);
                    String field = "status";
                    boolean allowed = true;
                    if (stateMachinesNode != null && stateMachinesNode.isArray()) {
                        for (JsonNode sm : stateMachinesNode) {
                            if (smId.equals(sm.path("id").asText(""))) {
                                field = sm.path("field").asText("status");
                                if (targetObj instanceof Map<?, ?> m && m.get(field) != null) {
                                    String curState = String.valueOf(m.get(field));
                                    allowed = false;
                                    for (JsonNode tr : sm.path("transitions")) {
                                        if (curState.equals(tr.path("from").asText()) && targetState.equals(tr.path("to").asText())) {
                                            allowed = true;
                                            break;
                                        }
                                    }
                                }
                            }
                        }
                    }
                    if (!allowed) {
                        thrownError = Map.of("status", 409, "message", "Invalid state transition to " + targetState);
                        traceEntry.put("thrown", thrownError);
                        trace.add(traceEntry);
                        stoppedReason = "THROWN";
                        currentId = null;
                        continue;
                    }
                    if (targetObj instanceof Map<?, ?> m) {
                        ((Map<String, Object>) m).put(field, targetState);
                        mockChanges.add(Map.of("op", "STATE_TRANSITION", "field", field, "newState", targetState));
                    }
                    traceEntry.put("newState", targetState);
                }
                case "control.forEach" -> {
                    Object listObj = resolveValue(cfg.path("list").asText(""), vars);
                    int count = (listObj instanceof List<?> l) ? Math.min(l.size(), maxLoops) : 0;
                    traceEntry.put("iterations", count);
                    nextHandle = "done";
                }
                case "service.call", "http.request", "notify.email" -> {
                    String outVar = cfg.path("output").asText("stubResult");
                    Object stubVal = stubs != null && stubs.containsKey(currentId)
                            ? stubs.get(currentId)
                            : Map.of("stubbed", true, "kind", kind);
                    vars.put(outVar, stubVal);
                    traceEntry.put("stubbed", true);
                    traceEntry.put("outputVar", outVar);
                }
                default -> {
                    completed = false;
                    stoppedReason = "UNSUPPORTED_STEP:" + kind;
                    traceEntry.put("unsupported", true);
                    trace.add(traceEntry);
                    currentId = null;
                    continue;
                }
            }

            trace.add(traceEntry);
            Map<String, String> edgesFromHere = outgoing.getOrDefault(currentId, Map.of());
            currentId = edgesFromHere.get(nextHandle);
        }

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("simulatedOnly", true);
        out.put("completed", completed);
        out.put("stoppedReason", stoppedReason);
        out.put("visitedNodeIds", visitedNodeIds);
        out.put("stepCount", steps);
        out.put("result", returnValue);
        if (thrownError != null) out.put("thrownError", thrownError);
        out.put("mockChanges", mockChanges);
        out.put("trace", trace);
        return out;
    }

    private List<Map<String, Object>> filterRows(List<Map<String, Object>> rows, JsonNode filters, Map<String, Object> vars) {
        if (filters == null || !filters.isArray() || filters.isEmpty()) {
            return new ArrayList<>(rows);
        }
        List<Map<String, Object>> matched = new ArrayList<>();
        for (Map<String, Object> row : rows) {
            boolean ok = true;
            for (JsonNode f : filters) {
                String field = f.path("field").asText("");
                String op = f.path("op").asText("eq");
                Object actual = row.get(field);
                Object expected = resolveValue(f.path("value").asText(""), vars);
                if (!compareValues(actual, op, expected)) {
                    ok = false;
                    break;
                }
            }
            if (ok) matched.add(row);
        }
        return matched;
    }

    private boolean evaluateConditions(JsonNode conditions, Map<String, Object> vars) {
        if (conditions == null || !conditions.isArray() || conditions.isEmpty()) {
            return true;
        }
        for (JsonNode c : conditions) {
            Object left = resolveValue(c.path("left").asText(c.path("field").asText("")), vars);
            String op = c.path("op").asText("eq");
            Object right = resolveValue(c.path("right").asText(c.path("value").asText("")), vars);
            if (!compareValues(left, op, right)) {
                return false;
            }
        }
        return true;
    }

    private boolean compareValues(Object actual, String op, Object expected) {
        return switch (op) {
            case "isNull" -> actual == null;
            case "isNotNull" -> actual != null;
            case "neq", "!=" -> !Objects.equals(String.valueOf(actual), String.valueOf(expected));
            case "gt", ">" -> toDecimal(actual).compareTo(toDecimal(expected)) > 0;
            case "gte", ">=" -> toDecimal(actual).compareTo(toDecimal(expected)) >= 0;
            case "lt", "<" -> toDecimal(actual).compareTo(toDecimal(expected)) < 0;
            case "lte", "<=" -> toDecimal(actual).compareTo(toDecimal(expected)) <= 0;
            case "contains" -> actual != null && expected != null && String.valueOf(actual).contains(String.valueOf(expected));
            default -> Objects.equals(String.valueOf(actual), String.valueOf(expected));
        };
    }

    private void applyAssignments(Map<String, Object> target, JsonNode assignments, Map<String, Object> vars) {
        if (assignments == null || !assignments.isArray()) return;
        for (JsonNode a : assignments) {
            String field = a.path("field").asText("");
            if (!field.isBlank()) {
                target.put(field, resolveValue(a.path("value").asText(""), vars));
            }
        }
    }

    private Object resolveValue(String expr, Map<String, Object> vars) {
        if (expr == null) return null;
        String trimmed = expr.trim();
        if (trimmed.startsWith("{{") && trimmed.endsWith("}}")) {
            trimmed = trimmed.substring(2, trimmed.length() - 2).trim();
            return lookupPath(trimmed, vars);
        }
        Object direct = lookupPath(trimmed, vars);
        if (direct != null) return direct;
        try {
            return new BigDecimal(trimmed);
        } catch (NumberFormatException ignored) {
            return trimmed;
        }
    }

    private Object lookupPath(String path, Map<String, Object> vars) {
        if (path == null || path.isBlank()) return null;
        String[] parts = path.split("\\.");
        Object cur = vars.get(parts[0]);
        for (int i = 1; i < parts.length && cur instanceof Map<?, ?> m; i++) {
            cur = m.get(parts[i]);
        }
        return cur;
    }

    private String interpolate(String text, Map<String, Object> vars) {
        if (text == null || !text.contains("{{")) return text;
        String result = text;
        for (var e : vars.entrySet()) {
            result = result.replace("{{" + e.getKey() + "}}", String.valueOf(e.getValue()));
        }
        return result;
    }

    private BigDecimal toDecimal(Object v) {
        if (v == null) return BigDecimal.ZERO;
        if (v instanceof BigDecimal bd) return bd;
        if (v instanceof Number n) return BigDecimal.valueOf(n.doubleValue());
        try {
            return new BigDecimal(String.valueOf(v).trim());
        } catch (Exception e) {
            return BigDecimal.ZERO;
        }
    }

    private String extractKind(JsonNode node) {
        return node.has("data") ? node.path("data").path("kind").asText("") : node.path("kind").asText("");
    }

    private JsonNode extractConfig(JsonNode node) {
        return node.has("data") ? node.path("data").path("config") : node.path("config");
    }
}
