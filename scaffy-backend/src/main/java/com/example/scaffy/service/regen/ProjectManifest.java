package com.example.scaffy.service.regen;

import java.util.Map;
import java.util.Objects;

/**
 * Machine-readable manifest recording every generated file with its SHA-256 hash.
 * Enables regeneration to classify files as UNCHANGED (safe to overwrite), MODIFIED (developer code),
 * or NEW (developer added), and never silently discard hand-written code.
 *
 * <p>Stored as {@code .scaffy/manifest.json} in the generated project. The manifest itself is NOT
 * included in {@link #fileHashes}, avoiding a chicken-and-egg hash problem.
 */
public record ProjectManifest(
        /** Scaffy version that generated this project, for future compatibility checks. */
        String scaffyVersion,
        /** Framework identifier, e.g. "SPRING_BOOT". */
        String frameworkId,
        /** Timestamp when the project was generated, ISO-8601 format. */
        String generatedAt,
        /** Project-root-relative path -> SHA-256 hex hash. Does NOT include the manifest file itself. */
        Map<String, String> fileHashes
) {
    public ProjectManifest {
        Objects.requireNonNull(scaffyVersion, "scaffyVersion cannot be null");
        Objects.requireNonNull(frameworkId, "frameworkId cannot be null");
        Objects.requireNonNull(generatedAt, "generatedAt cannot be null");
        Objects.requireNonNull(fileHashes, "fileHashes cannot be null");
        fileHashes = Map.copyOf(fileHashes); // Defensive copy
    }
}
