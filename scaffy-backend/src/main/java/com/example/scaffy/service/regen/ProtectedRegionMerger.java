package com.example.scaffy.service.regen;

import java.util.*;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Extracts and merges protected regions between old and new versions of generated files.
 * Protected regions are marked with:
 * <pre>
 *   // SCAFFY_PROTECTED_REGION_BEGIN:regionId
 *   ... custom code ...
 *   // SCAFFY_PROTECTED_REGION_END:regionId
 * </pre>
 * On regeneration, the custom code is carried over into the new template.
 */
public class ProtectedRegionMerger {

    private static final Pattern BEGIN_PATTERN = Pattern.compile(
            "//\\s*SCAFFY_PROTECTED_REGION_BEGIN:(\\w+)\\s*$",
            Pattern.MULTILINE
    );
    private static final Pattern END_PATTERN = Pattern.compile(
            "//\\s*SCAFFY_PROTECTED_REGION_END:(\\w+)\\s*$",
            Pattern.MULTILINE
    );

    /**
     * Extracts all protected regions from the given file content.
     * Returns a map of regionId -> content (including the markers themselves).
     */
    public static Map<String, String> extractProtectedRegions(String content) {
        Map<String, String> regions = new HashMap<>();
        Matcher beginMatcher = BEGIN_PATTERN.matcher(content);
        
        while (beginMatcher.find()) {
            String regionId = beginMatcher.group(1);
            int beginStart = beginMatcher.start();
            
            // Find the matching END marker
            Matcher endMatcher = END_PATTERN.matcher(content);
            endMatcher.region(beginMatcher.end(), content.length());
            
            if (endMatcher.find() && endMatcher.group(1).equals(regionId)) {
                int endEnd = endMatcher.end();
                String regionContent = content.substring(beginStart, endEnd);
                regions.put(regionId, regionContent);
            } else {
                // Unmatched BEGIN marker - skip it (malformed)
                System.err.println("WARNING: Unmatched SCAFFY_PROTECTED_REGION_BEGIN:" + regionId);
            }
        }
        
        return regions;
    }

    /**
     * Merges protected regions from the old file into the new template.
     * For each region in the new template, replaces it with the corresponding region from oldContent
     * (if it exists). If the region doesn't exist in oldContent, keeps the template's default.
     *
     * @return the merged content
     */
    public static String mergeProtectedRegions(String newContent, String oldContent) {
        Map<String, String> oldRegions = extractProtectedRegions(oldContent);
        if (oldRegions.isEmpty()) {
            // No custom code to preserve
            return newContent;
        }

        StringBuilder merged = new StringBuilder();
        int lastEnd = 0;
        Matcher beginMatcher = BEGIN_PATTERN.matcher(newContent);

        while (beginMatcher.find()) {
            String regionId = beginMatcher.group(1);
            int beginStart = beginMatcher.start();

            // Find the matching END marker in the new content
            Matcher endMatcher = END_PATTERN.matcher(newContent);
            endMatcher.region(beginMatcher.end(), newContent.length());

            if (endMatcher.find() && endMatcher.group(1).equals(regionId)) {
                int endEnd = endMatcher.end();
                
                // Append everything before this region
                merged.append(newContent, lastEnd, beginStart);
                
                // Insert the old region if it exists, otherwise keep the new template's default
                if (oldRegions.containsKey(regionId)) {
                    merged.append(oldRegions.get(regionId));
                } else {
                    // First time this region appears - keep the template default
                    merged.append(newContent, beginStart, endEnd);
                }
                
                lastEnd = endEnd;
            }
        }

        // Append any remaining content after the last region
        merged.append(newContent.substring(lastEnd));
        return merged.toString();
    }

    /**
     * Checks if the given content contains any protected region markers.
     */
    public static boolean hasProtectedRegions(String content) {
        return BEGIN_PATTERN.matcher(content).find();
    }
}
