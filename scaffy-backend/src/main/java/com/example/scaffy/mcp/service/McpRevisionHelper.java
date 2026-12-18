package com.example.scaffy.mcp.service;

import com.example.scaffy.model.Project;
import org.springframework.stereotype.Component;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

/**
 * Computes opaque revision strings for projects.
 * Uses optimistic-locked designRevision ("r<N>") when present, falling back to a tagged SHA-256 fingerprint.
 */
@Component
public class McpRevisionHelper {

    public String revisionOf(Project project) {
        if (project == null) {
            return "fp:empty";
        }
        if (project.getId() != null && project.getDesignRevision() != null) {
            return "r" + project.getDesignRevision();
        }
        String canonical = (project.getName() != null ? project.getName() : "")
                + "|" + (project.getTargetFramework() != null ? project.getTargetFramework() : "")
                + "|" + (project.getDiagramJson() != null ? project.getDiagramJson() : "")
                + "|" + (project.getWorkflowsJson() != null ? project.getWorkflowsJson() : "");
        return "fp:" + sha256Hex(canonical).substring(0, 16);
    }

    public String sha256Hex(String text) {
        return sha256Hex((text != null ? text : "").getBytes(StandardCharsets.UTF_8));
    }

    public String sha256Hex(byte[] bytes) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(bytes);
            StringBuilder sb = new StringBuilder(digest.length * 2);
            for (byte b : digest) {
                sb.append(String.format("%02x", b));
            }
            return sb.toString();
        } catch (Exception e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }
}
