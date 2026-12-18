package com.example.scaffy.mcp.service;

import org.springframework.stereotype.Component;

import java.util.*;

/**
 * Redacts sensitive literal values from workflow configs, headers, and connection strings.
 */
@Component
public class McpRedactor {

    public static final String REDACTED = "[REDACTED]";

    private static final List<String> SENSITIVE_KEYS = List.of(
            "authorization", "password", "passwd", "secret", "token", "apikey", "api_key",
            "api-key", "bearer", "credential", "privatekey", "private_key", "connectionstring",
            "connection_string", "smtp", "webhooksecret", "accesskey", "access_key"
    );

    public boolean isSensitiveKey(String key) {
        if (key == null) return false;
        String normalized = key.toLowerCase(Locale.ROOT).replaceAll("[\\s_-]", "");
        for (String sensitive : SENSITIVE_KEYS) {
            String normSens = sensitive.replaceAll("[\\s_-]", "");
            if (normalized.contains(normSens)) {
                return true;
            }
        }
        return false;
    }

    @SuppressWarnings("unchecked")
    public Object redactObject(Object value) {
        if (value == null) return null;
        if (value instanceof Map<?, ?> map) {
            Map<String, Object> out = new LinkedHashMap<>();
            for (Map.Entry<?, ?> entry : map.entrySet()) {
                String k = String.valueOf(entry.getKey());
                if (isSensitiveKey(k)) {
                    out.put(k, REDACTED);
                } else {
                    out.put(k, redactObject(entry.getValue()));
                }
            }
            return out;
        }
        if (value instanceof List<?> list) {
            List<Object> out = new ArrayList<>(list.size());
            for (Object item : list) {
                out.add(redactObject(item));
            }
            return out;
        }
        if (value instanceof String s) {
            return redactString(s);
        }
        return value;
    }

    public String redactString(String s) {
        if (s == null) return null;
        String lower = s.toLowerCase(Locale.ROOT);
        if (lower.startsWith("bearer ") || lower.startsWith("basic ")
                || lower.startsWith("jdbc:") || lower.startsWith("postgres://")
                || lower.startsWith("postgresql://") || lower.startsWith("mongodb://")) {
            return REDACTED;
        }
        return s;
    }
}
