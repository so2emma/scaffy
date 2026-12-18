package com.example.scaffy.mcp.service;

import org.springframework.stereotype.Component;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Low-cardinality operational metrics for MCP server activity.
 * Never includes usernames, project IDs, or tool arguments in metric keys.
 */
@Component
public class McpMetrics {
    private final ConcurrentHashMap<String, AtomicLong> outcomeCounters = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, AtomicLong> totalDurationMs = new ConcurrentHashMap<>();
    private final AtomicInteger activeGenerations = new AtomicInteger(0);
    private final AtomicLong artifactsCleaned = new AtomicLong(0);

    public void recordOperation(String action, String outcome, long elapsedMs) {
        String key = action + ":" + outcome;
        outcomeCounters.computeIfAbsent(key, k -> new AtomicLong()).incrementAndGet();
        totalDurationMs.computeIfAbsent(action, k -> new AtomicLong()).addAndGet(Math.max(0L, elapsedMs));
    }

    public void incrementActiveGenerations() {
        activeGenerations.incrementAndGet();
    }

    public void decrementActiveGenerations() {
        activeGenerations.decrementAndGet();
    }

    public int getActiveGenerations() {
        return activeGenerations.get();
    }

    public void recordArtifactsCleaned(long count) {
        artifactsCleaned.addAndGet(count);
    }

    public Map<String, Object> snapshot() {
        Map<String, Long> outcomes = new LinkedHashMap<>();
        outcomeCounters.forEach((k, v) -> outcomes.put(k, v.get()));
        Map<String, Long> durations = new LinkedHashMap<>();
        totalDurationMs.forEach((k, v) -> durations.put(k, v.get()));
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("outcomes", outcomes);
        out.put("totalDurationMs", durations);
        out.put("activeGenerations", activeGenerations.get());
        out.put("artifactsCleaned", artifactsCleaned.get());
        return out;
    }
}
