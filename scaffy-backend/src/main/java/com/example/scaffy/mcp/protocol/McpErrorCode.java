package com.example.scaffy.mcp.protocol;

public enum McpErrorCode {
    NOT_FOUND(false),
    FORBIDDEN(false),
    REVISION_CONFLICT(false),
    INVALID_DESIGN(false),
    UNSUPPORTED_SNAPSHOT(false),
    UNSUPPORTED_FEATURE(false),
    IDEMPOTENCY_CONFLICT(false),
    EXPIRED(false),
    LIMIT_EXCEEDED(false),
    TEMPORARILY_UNAVAILABLE(true);

    private final boolean defaultRetryable;

    McpErrorCode(boolean defaultRetryable) {
        this.defaultRetryable = defaultRetryable;
    }

    public boolean isDefaultRetryable() {
        return defaultRetryable;
    }
}
