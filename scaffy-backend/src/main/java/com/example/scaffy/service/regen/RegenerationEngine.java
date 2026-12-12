package com.example.scaffy.service.regen;

import org.springframework.stereotype.Service;

import java.util.*;

/**
 * Core regeneration engine: given an old manifest + current file set + newly generated project,
 * computes which files to overwrite, merge, preserve, or mark as obsolete.
 * Never silently discards developer code.
 */
@Service
public class RegenerationEngine {

    /**
     * Performs safe regeneration.
     *
     * @param oldManifest       The manifest from the previous generation (may be null for first-time regen)
     * @param currentFiles      The current project files (path -> content), including any developer modifications
     * @param newGeneratedFiles The freshly generated project from the updated diagram
     * @param newManifest       The manifest for the new generation
     * @return Merged files and per-file action report
     */
    public RegenerationResult regenerate(
            ProjectManifest oldManifest,
            Map<String, String> currentFiles,
            Map<String, String> newGeneratedFiles,
            ProjectManifest newManifest
    ) {
        Map<String, String> result = new LinkedHashMap<>();
        List<RegenerationResult.FileAction> actions = new ArrayList<>();

        Set<String> oldPaths = oldManifest != null ? oldManifest.fileHashes().keySet() : Set.of();
        Set<String> currentPaths = currentFiles.keySet();
        Set<String> newPaths = newGeneratedFiles.keySet();

        // Process files that exist in the new generation
        for (String path : newPaths) {
            String newContent = newGeneratedFiles.get(path);
            String currentContent = currentFiles.get(path);
            String oldHash = oldManifest != null ? oldManifest.fileHashes().get(path) : null;

            if (currentContent == null) {
                // File is new (didn't exist before)
                result.put(path, newContent);
                actions.add(new RegenerationResult.FileAction(
                        path,
                        RegenerationResult.ActionType.ADDED,
                        "New file generated from updated diagram"
                ));
            } else {
                // File existed before - check if developer modified it
                String currentHash = FileHasher.sha256(currentContent);
                boolean developerModified = oldHash != null && !currentHash.equals(oldHash);

                if (!developerModified) {
                    // File unchanged since generation - safe to overwrite
                    result.put(path, newContent);
                    actions.add(new RegenerationResult.FileAction(
                            path,
                            RegenerationResult.ActionType.OVERWRITTEN,
                            "File unchanged, updated to new template"
                    ));
                } else {
                    // Developer modified this file - preserve their version
                    result.put(path, currentContent);
                    actions.add(new RegenerationResult.FileAction(
                            path,
                            RegenerationResult.ActionType.PRESERVED,
                            "File modified by developer, keeping existing version"
                    ));
                }
            }
        }

        // Process files that exist in current project but not in new generation
        for (String path : currentPaths) {
            if (!newPaths.contains(path)) {
                boolean wasGenerated = oldPaths.contains(path);
                if (wasGenerated) {
                    // File was generated before but is no longer needed (entity deleted?)
                    // Keep it but mark as obsolete so user can decide
                    result.put(path, currentFiles.get(path));
                    actions.add(new RegenerationResult.FileAction(
                            path,
                            RegenerationResult.ActionType.OBSOLETE,
                            "File no longer generated (entity removed from diagram?), keeping existing version"
                    ));
                } else {
                    // File added by developer - always preserve
                    result.put(path, currentFiles.get(path));
                    actions.add(new RegenerationResult.FileAction(
                            path,
                            RegenerationResult.ActionType.DEVELOPER_ADDED,
                            "File added by developer, preserved"
                    ));
                }
            }
        }

        return new RegenerationResult(result, actions, newManifest);
    }
}
