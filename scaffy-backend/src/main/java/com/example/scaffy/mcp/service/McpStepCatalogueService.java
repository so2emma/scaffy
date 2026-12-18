package com.example.scaffy.mcp.service;

import org.springframework.stereotype.Service;

import java.util.*;

/**
 * Versioned backend catalogue of supported Scaffy visual workflow step types,
 * aligned with scaffy-frontend/src/workflow/nodeDefs.ts.
 */
@Service
public class McpStepCatalogueService {

    public static final String CATALOGUE_VERSION = "1.0";

    public record StepTypeDef(
            String kind,
            String category,
            String label,
            List<String> outputHandles,
            boolean editable,
            boolean simulatable,
            boolean exportableSpringBoot
    ) {}

    private static final List<String> NEXT = List.of("next");
    private static final List<String> NONE = List.of();

    private final Map<String, StepTypeDef> defsByKind;

    public McpStepCatalogueService() {
        List<StepTypeDef> defs = List.of(
                new StepTypeDef("entry.method", "trigger", "Service method", NEXT, true, true, true),
                new StepTypeDef("trigger.manual", "trigger", "API call", NEXT, true, true, true),
                new StepTypeDef("trigger.schedule", "trigger", "Scheduled job", NEXT, true, true, true),
                new StepTypeDef("trigger.entity", "trigger", "Entity lifecycle", NEXT, true, true, true),
                new StepTypeDef("trigger.webhook", "trigger", "Webhook", NEXT, true, true, true),

                new StepTypeDef("data.find", "data", "Find records", NEXT, true, true, true),
                new StepTypeDef("map.toEntity", "data", "Map DTO to entity", NEXT, true, true, true),
                new StepTypeDef("map.updateFromDto", "data", "Update entity from DTO", NEXT, true, true, true),
                new StepTypeDef("map.toDto", "data", "Map entity to DTO", NEXT, true, true, true),
                new StepTypeDef("data.save", "data", "Save entity", NEXT, true, true, true),
                new StepTypeDef("data.create", "data", "Create record", NEXT, true, true, true),
                new StepTypeDef("data.update", "data", "Update record", NEXT, true, true, true),
                new StepTypeDef("data.delete", "data", "Delete record", NEXT, true, true, true),

                new StepTypeDef("logic.if", "logic", "Condition branch", List.of("true", "false"), true, true, true),
                new StepTypeDef("logic.set", "logic", "Set variable", NEXT, true, true, true),
                new StepTypeDef("logic.math", "logic", "Math calculation", NEXT, true, true, true),
                new StepTypeDef("logic.aggregate", "logic", "Aggregate list", NEXT, true, true, true),

                new StepTypeDef("control.forEach", "control", "For each item", List.of("item", "done"), true, true, true),
                new StepTypeDef("control.stop", "control", "Stop", NONE, true, true, true),
                new StepTypeDef("control.throw", "control", "Throw business error", NONE, true, true, true),
                new StepTypeDef("control.return", "control", "Return value", NONE, true, true, true),
                new StepTypeDef("state.transition", "control", "State transition", NEXT, true, true, true),

                new StepTypeDef("service.call", "integration", "Call peer service", NEXT, true, true, true),
                new StepTypeDef("http.request", "integration", "HTTP request (stubbed in sim)", NEXT, true, true, true),
                new StepTypeDef("notify.email", "integration", "Send email (stubbed in sim)", NEXT, true, true, true)
        );
        Map<String, StepTypeDef> map = new LinkedHashMap<>();
        for (StepTypeDef d : defs) {
            map.put(d.kind(), d);
        }
        this.defsByKind = Collections.unmodifiableMap(map);
    }

    public List<StepTypeDef> listAll(String category) {
        if (category == null || category.isBlank()) {
            return List.copyOf(defsByKind.values());
        }
        return defsByKind.values().stream()
                .filter(d -> d.category().equalsIgnoreCase(category.trim()))
                .toList();
    }

    public Optional<StepTypeDef> find(String kind) {
        return Optional.ofNullable(defsByKind.get(kind));
    }

    public boolean isValidHandle(String kind, String handle) {
        StepTypeDef def = defsByKind.get(kind);
        if (def == null) return false;
        if (handle == null || handle.isBlank()) {
            return def.outputHandles().contains("next");
        }
        if ("out".equals(handle) && def.outputHandles().contains("next")) {
            return true; // backward-compatible alias
        }
        return def.outputHandles().contains(handle);
    }

    public boolean isTrigger(String kind) {
        return kind != null && (kind.startsWith("trigger.") || "entry.method".equals(kind));
    }
}
