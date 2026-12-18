package com.example.scaffy.mcp.protocol;

import lombok.Getter;

@Getter
public class McpDomainException extends RuntimeException {
    private final McpErrorCode code;
    private final boolean retryable;
    private final String fieldPath;
    private final Integer operationIndex;
    private final String currentRevision;

    public McpDomainException(McpErrorCode code, String message) {
        this(code, message, code.isDefaultRetryable(), null, null, null);
    }

    public McpDomainException(McpErrorCode code, String message, String fieldPath) {
        this(code, message, code.isDefaultRetryable(), fieldPath, null, null);
    }

    public McpDomainException(
            McpErrorCode code,
            String message,
            boolean retryable,
            String fieldPath,
            Integer operationIndex,
            String currentRevision) {
        super(message);
        this.code = code;
        this.retryable = retryable;
        this.fieldPath = fieldPath;
        this.operationIndex = operationIndex;
        this.currentRevision = currentRevision;
    }

    public static McpDomainException notFound(String message) {
        return new McpDomainException(McpErrorCode.NOT_FOUND, message);
    }

    public static McpDomainException forbidden(String message) {
        return new McpDomainException(McpErrorCode.FORBIDDEN, message);
    }

    public static McpDomainException revisionConflict(String message, String currentRevision) {
        return new McpDomainException(McpErrorCode.REVISION_CONFLICT, message, false, "revision", null, currentRevision);
    }

    public static McpDomainException invalidDesign(String message, String fieldPath, Integer operationIndex) {
        return new McpDomainException(McpErrorCode.INVALID_DESIGN, message, false, fieldPath, operationIndex, null);
    }

    public static McpDomainException invalidDesign(String message, String fieldPath) {
        return invalidDesign(message, fieldPath, null);
    }

    public static McpDomainException unsupportedSnapshot(String message) {
        return new McpDomainException(McpErrorCode.UNSUPPORTED_SNAPSHOT, message);
    }

    public static McpDomainException unsupportedFeature(String message, String fieldPath) {
        return new McpDomainException(McpErrorCode.UNSUPPORTED_FEATURE, message, fieldPath);
    }

    public static McpDomainException idempotencyConflict(String message) {
        return new McpDomainException(McpErrorCode.IDEMPOTENCY_CONFLICT, message, "idempotencyKey");
    }

    public static McpDomainException expired(String message) {
        return new McpDomainException(McpErrorCode.EXPIRED, message);
    }

    public static McpDomainException limitExceeded(String message, String fieldPath) {
        return new McpDomainException(McpErrorCode.LIMIT_EXCEEDED, message, fieldPath);
    }

    public static McpDomainException temporarilyUnavailable(String message) {
        return new McpDomainException(McpErrorCode.TEMPORARILY_UNAVAILABLE, message, true, null, null, null);
    }
}
