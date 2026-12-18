package com.example.scaffy.mcp.protocol;

import io.modelcontextprotocol.spec.McpSchema;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

public final class McpResultBuilder {

    private McpResultBuilder() {
    }

    public static McpSchema.CallToolResult success(
            String requestId,
            String summary,
            Object data,
            String revision,
            List<String> warnings) {
        Map<String, Object> envelope = new LinkedHashMap<>();
        envelope.put("ok", true);
        envelope.put("requestId", requestId);
        if (revision != null) {
            envelope.put("revision", revision);
        }
        envelope.put("data", data);
        envelope.put("warnings", warnings != null ? warnings : List.of());

        return McpSchema.CallToolResult.builder()
                .isError(false)
                .addTextContent(summary != null ? summary : "OK")
                .structuredContent(envelope)
                .build();
    }

    public static McpSchema.CallToolResult error(String requestId, McpDomainException ex) {
        Map<String, Object> errObj = new LinkedHashMap<>();
        errObj.put("code", ex.getCode().name());
        errObj.put("message", sanitizeMessage(ex.getMessage()));
        errObj.put("retryable", ex.isRetryable());
        if (ex.getFieldPath() != null) {
            errObj.put("fieldPath", ex.getFieldPath());
        }
        if (ex.getOperationIndex() != null) {
            errObj.put("operationIndex", ex.getOperationIndex());
        }
        if (ex.getCurrentRevision() != null) {
            errObj.put("currentRevision", ex.getCurrentRevision());
        }

        Map<String, Object> envelope = new LinkedHashMap<>();
        envelope.put("ok", false);
        envelope.put("requestId", requestId);
        envelope.put("error", errObj);

        String summary = ex.getCode().name() + ": " + sanitizeMessage(ex.getMessage());
        return McpSchema.CallToolResult.builder()
                .isError(true)
                .addTextContent(summary)
                .structuredContent(envelope)
                .build();
    }

    public static McpSchema.CallToolResult unexpectedError(String requestId) {
        return error(requestId, McpDomainException.temporarilyUnavailable(
                "An internal error occurred while executing the request."));
    }

    private static String sanitizeMessage(String msg) {
        if (msg == null || msg.isBlank()) {
            return "Request could not be completed.";
        }
        String singleLine = msg.replace('\r', ' ').replace('\n', ' ').trim();
        return singleLine.length() > 500 ? singleLine.substring(0, 500) + "..." : singleLine;
    }
}
