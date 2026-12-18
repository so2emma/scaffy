package com.example.scaffy.mcp.registry;

import java.util.List;
import java.util.UUID;

public record McpToolExecutionResult(
        String summary,
        Object data,
        String revision,
        List<String> warnings,
        UUID auditedProjectId
) {
    public static McpToolExecutionResult of(String summary, Object data) {
        return new McpToolExecutionResult(summary, data, null, List.of(), null);
    }

    public static McpToolExecutionResult of(String summary, Object data, String revision, List<String> warnings, UUID projectId) {
        return new McpToolExecutionResult(summary, data, revision, warnings != null ? warnings : List.of(), projectId);
    }
}
