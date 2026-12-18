package com.example.scaffy.mcp.registry;

import com.example.scaffy.mcp.security.McpCallerContext;

import java.util.Map;

public interface McpToolHandler {

    String name();

    String title();

    String description();

    String requiredScope();

    McpFeatureGate featureGate();

    String inputSchemaJson();

    default boolean readOnlyHint() {
        return true;
    }

    default boolean destructiveHint() {
        return false;
    }

    default boolean idempotentHint() {
        return readOnlyHint();
    }

    McpToolExecutionResult execute(McpCallerContext caller, Map<String, Object> arguments);
}
