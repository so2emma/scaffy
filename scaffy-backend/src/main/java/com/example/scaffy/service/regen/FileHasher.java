package com.example.scaffy.service.regen;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;

/**
 * Computes deterministic SHA-256 hashes for file content.
 * Used by the manifest to detect when files have been modified by developers.
 */
public class FileHasher {

    private static final HexFormat HEX = HexFormat.of();

    /**
     * Computes SHA-256 hash of the given content, returned as a lowercase hex string.
     * Deterministic: identical content always produces the same hash.
     */
    public static String sha256(String content) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] hash = digest.digest(content.getBytes(StandardCharsets.UTF_8));
            return HEX.formatHex(hash);
        } catch (NoSuchAlgorithmException e) {
            throw new RuntimeException("SHA-256 algorithm not available", e);
        }
    }
}
