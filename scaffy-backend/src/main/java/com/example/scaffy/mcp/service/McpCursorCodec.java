package com.example.scaffy.mcp.service;

import com.example.scaffy.mcp.protocol.McpDomainException;
import org.springframework.stereotype.Component;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Base64;
import java.util.UUID;

/**
 * Opaque pagination cursor bound to caller UUID and filter fingerprint.
 */
@Component
public class McpCursorCodec {

    public String encode(UUID userId, String filterKey, int offset) {
        String sig = hash(userId + "|" + filterKey);
        String raw = offset + "|" + sig;
        return Base64.getUrlEncoder().withoutPadding().encodeToString(raw.getBytes(StandardCharsets.UTF_8));
    }

    public int decode(String cursor, UUID userId, String filterKey) {
        if (cursor == null || cursor.isBlank()) {
            return 0;
        }
        try {
            String raw = new String(Base64.getUrlDecoder().decode(cursor), StandardCharsets.UTF_8);
            String[] parts = raw.split("\\|", 2);
            if (parts.length != 2) {
                throw McpDomainException.invalidDesign("Malformed pagination cursor.", "cursor");
            }
            int offset = Integer.parseInt(parts[0]);
            String expectedSig = hash(userId + "|" + filterKey);
            if (offset < 0 || !expectedSig.equals(parts[1])) {
                throw McpDomainException.invalidDesign("Cursor does not match caller or query parameters.", "cursor");
            }
            return offset;
        } catch (McpDomainException ex) {
            throw ex;
        } catch (Exception ex) {
            throw McpDomainException.invalidDesign("Malformed pagination cursor.", "cursor");
        }
    }

    private String hash(String input) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(input.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < 8; i++) {
                sb.append(String.format("%02x", digest[i]));
            }
            return sb.toString();
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }
}
