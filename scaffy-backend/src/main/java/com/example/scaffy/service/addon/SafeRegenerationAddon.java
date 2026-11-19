package com.example.scaffy.service.addon;

import com.example.scaffy.model.FeatureDescriptor;
import com.example.scaffy.service.GenContext;
import com.example.scaffy.service.GeneratorAddon;
import com.example.scaffy.service.regen.FileHasher;
import com.example.scaffy.service.regen.ProjectManifest;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.SerializationFeature;
import org.springframework.stereotype.Component;

import java.time.Instant;
import java.util.*;

/**
 * Adds safe regeneration support: generates a manifest recording file hashes, so developers can
 * regenerate after diagram changes without losing hand-written code.
 *
 * <p>Runs LAST (order=1000) to observe the complete file set via {@link GenContext#emitted()}.
 * Produces {@code .scaffy/manifest.json} and {@code .scaffy/README.md} with regeneration instructions.
 *
 * <p>Strategy: NO protected region markers in generated code. Instead, the regeneration engine
 * preserves any file that was modified by comparing hashes. Developers are instructed to create
 * separate *Custom classes for extensions rather than modifying generated ServiceImpl directly.
 */
@Component
public class SafeRegenerationAddon implements GeneratorAddon {

    private static final String SCAFFY_VERSION = "1.0.0";
    private final ObjectMapper objectMapper;

    public SafeRegenerationAddon() {
        this.objectMapper = new ObjectMapper();
        this.objectMapper.enable(SerializationFeature.INDENT_OUTPUT);
        this.objectMapper.configure(SerializationFeature.ORDER_MAP_ENTRIES_BY_KEYS, true);
    }

    @Override
    public String id() {
        return "safeRegeneration";
    }

    @Override
    public boolean appliesTo(String frameworkId) {
        return "SPRING_BOOT".equals(frameworkId);
    }

    @Override
    public List<FeatureDescriptor> features() {
        return List.of(new FeatureDescriptor(
                "safeRegeneration",
                "Safe Regeneration",
                "Protects custom code during regeneration with manifest tracking",
                false
        ));
    }

    @Override
    public int order() {
        return 1000; // Run LAST to observe all files
    }

    @Override
    public Map<String, String> files(GenContext ctx) throws Exception {
        Map<String, String> files = new LinkedHashMap<>();
        
        // Generate manifest for ALL files (core + addons)
        // The manifest itself is NOT included in the hash map (chicken-and-egg problem)
        String manifestJson = generateManifest(ctx, ctx.emitted());
        files.put(".scaffy/manifest.json", manifestJson);
        
        // Add README explaining safe regeneration
        files.put(".scaffy/README.md", generateReadme(ctx));
        
        return files;
    }

    /**
     * Generates the manifest JSON recording every file with its SHA-256 hash.
     * The manifest itself is NOT included in the hash map.
     */
    private String generateManifest(GenContext ctx, Map<String, String> allFiles) throws Exception {
        Map<String, String> hashes = new TreeMap<>(); // Sorted for determinism
        
        for (Map.Entry<String, String> entry : allFiles.entrySet()) {
            String path = entry.getKey();
            String content = entry.getValue();
            hashes.put(path, FileHasher.sha256(content));
        }
        
        ProjectManifest manifest = new ProjectManifest(
                SCAFFY_VERSION,
                "SPRING_BOOT",
                Instant.now().toString(),
                hashes
        );
        
        return objectMapper.writeValueAsString(manifest);
    }

    private String generateReadme(GenContext ctx) {
        return """
                # Scaffy Safe Regeneration
                
                This directory contains metadata for safe project regeneration.
                
                ## How It Works
                
                The `manifest.json` file records the SHA-256 hash of every generated file. When you
                regenerate the project after modifying your diagram, Scaffy compares the current files
                with these hashes to detect which files you've modified.
                
                **Modified files are NEVER silently overwritten.** Instead, Scaffy reports them as
                "preserved" and keeps your version.
                
                ## Best Practices
                
                1. **Don't modify generated ServiceImpl classes directly.** Instead, create separate
                   custom service classes (e.g., `ProductServiceCustom`) that delegate to or extend
                   the generated ones.
                
                2. **Keep the `.scaffy` directory in version control** so your team can regenerate safely.
                
                3. **Review the regeneration report** after each regeneration to understand what changed.
                
                ## Files You Can Safely Modify
                
                - `application.properties` / `application-*.properties` (will be preserved if modified)
                - Any files you create (e.g., custom controllers, utilities, etc.)
                
                ## Files That Will Be Overwritten
                
                - Entity, DTO, Mapper, Repository, Controller files (if unchanged since generation)
                - ServiceImpl files (if unchanged since generation)
                - `pom.xml` (if unchanged)
                
                ## Regeneration Endpoint
                
                Use the `/api/regeneration/merge` endpoint to safely regenerate:
                
                ```json
                POST /api/regeneration/merge
                {
                  "oldManifest": { ... },
                  "currentFiles": { "path": "content", ... },
                  "diagram": { ... updated diagram ... }
                }
                ```
                
                The response includes a per-file action report showing what was done with each file.
                """;
    }
}
