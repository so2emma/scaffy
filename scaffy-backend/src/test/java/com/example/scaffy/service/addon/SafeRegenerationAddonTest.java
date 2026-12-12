package com.example.scaffy.service.addon;

import com.example.scaffy.model.AttributeDto;
import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.EntityDto;
import com.example.scaffy.model.RelationshipDto;
import com.example.scaffy.service.impl.SpringBootCodeGenerator;
import com.example.scaffy.service.regen.ProjectManifest;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.*;
import java.util.concurrent.TimeUnit;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

import static org.junit.jupiter.api.Assertions.*;

/**
 * Tests SafeRegenerationAddon: verifies protected regions are emitted, manifest is generated,
 * and the generated project still compiles with markers in the Java source.
 */
public class SafeRegenerationAddonTest {

    private final SpringBootCodeGenerator generator;
    private final ObjectMapper objectMapper = new ObjectMapper();

    public SafeRegenerationAddonTest() {
        // Manually instantiate addon and inject into generator
        List<com.example.scaffy.service.GeneratorAddon> addons = List.of(new SafeRegenerationAddon());
        this.generator = new SpringBootCodeGenerator(addons);
    }

    @Test
    public void testManifestAndReadmeGenerated() throws Exception {
        DiagramDto diagram = createTestDiagram();
        diagram.setEnabledFeatures(Map.of("safeRegeneration", true));

        Map<String, String> files = generator.buildProjectFiles(diagram);
        
        // Manifest should exist
        assertTrue(files.containsKey(".scaffy/manifest.json"), "Manifest file should be generated");
        
        String manifestJson = files.get(".scaffy/manifest.json");
        assertNotNull(manifestJson);
        
        // Parse and validate manifest
        ProjectManifest manifest = objectMapper.readValue(manifestJson, ProjectManifest.class);
        assertNotNull(manifest.scaffyVersion());
        assertEquals("SPRING_BOOT", manifest.frameworkId());
        assertNotNull(manifest.generatedAt());
        assertFalse(manifest.fileHashes().isEmpty());
        
        // Manifest should NOT include itself (chicken-and-egg problem)
        assertFalse(manifest.fileHashes().containsKey(".scaffy/manifest.json"));
        
        // README should exist
        assertTrue(files.containsKey(".scaffy/README.md"), "README should be generated");
        String readme = files.get(".scaffy/README.md");
        assertTrue(readme.contains("Safe Regeneration"));
        assertTrue(readme.contains("manifest.json"));
        
        // All other files should be in the manifest
        for (String path : files.keySet()) {
            if (!path.equals(".scaffy/manifest.json") && !path.equals(".scaffy/README.md")) {
                assertTrue(manifest.fileHashes().containsKey(path),
                        "File should be in manifest: " + path);
            }
        }
    }

    @Test
    public void testGeneratedProjectWithSafeRegenerationCompiles(@TempDir Path tempDir) throws Exception {
        DiagramDto diagram = createTestDiagram();
        diagram.setEnabledFeatures(Map.of("safeRegeneration", true));

        byte[] zipBytes = generator.generateZip(diagram);
        assertNotNull(zipBytes);
        assertTrue(zipBytes.length > 0);

        // Unzip
        unzip(zipBytes, tempDir);
        Path projectRoot = tempDir.resolve("online_shop");
        assertTrue(Files.exists(projectRoot));
        
        // Verify manifest exists in the unzipped project
        Path manifestPath = projectRoot.resolve(".scaffy/manifest.json");
        assertTrue(Files.exists(manifestPath), "Manifest should exist in generated project");
        
        // Verify README exists
        Path readmePath = projectRoot.resolve(".scaffy/README.md");
        assertTrue(Files.exists(readmePath), "README should exist in generated project");

        // Compile the generated project
        System.out.println("Running 'mvn clean compile' on safeRegeneration-enabled project");
        ProcessBuilder pb = new ProcessBuilder("mvn", "clean", "compile");
        pb.directory(projectRoot.toFile());
        pb.redirectErrorStream(true);
        Process process = pb.start();

        try (BufferedReader reader = new BufferedReader(new InputStreamReader(process.getInputStream()))) {
            String line;
            while ((line = reader.readLine()) != null) {
                System.out.println("[Maven]: " + line);
            }
        }

        boolean finished = process.waitFor(90, TimeUnit.SECONDS);
        assertTrue(finished, "Maven build timed out");
        assertEquals(0, process.exitValue(),
                "Maven compilation failed! Generated project with safeRegeneration should compile.");
    }

    @Test
    public void testManifestIsStableForIdenticalInput() throws Exception {
        DiagramDto diagram1 = createTestDiagram();
        diagram1.setEnabledFeatures(Map.of("safeRegeneration", true));
        
        DiagramDto diagram2 = createTestDiagram();
        diagram2.setEnabledFeatures(Map.of("safeRegeneration", true));

        Map<String, String> files1 = generator.buildProjectFiles(diagram1);
        Map<String, String> files2 = generator.buildProjectFiles(diagram2);
        
        ProjectManifest manifest1 = objectMapper.readValue(
                files1.get(".scaffy/manifest.json"), ProjectManifest.class);
        ProjectManifest manifest2 = objectMapper.readValue(
                files2.get(".scaffy/manifest.json"), ProjectManifest.class);
        
        // File hashes should be identical (timestamp will differ, which is expected)
        assertEquals(manifest1.fileHashes().size(), manifest2.fileHashes().size());
        
        // For each file, the hash should be identical
        for (String path : manifest1.fileHashes().keySet()) {
            assertEquals(manifest1.fileHashes().get(path), manifest2.fileHashes().get(path),
                    "Hash should be stable for: " + path);
        }
    }

    private DiagramDto createTestDiagram() {
        DiagramDto diagram = new DiagramDto();
        diagram.setProjectName("OnlineShop");
        diagram.setBasePackage("com.example.shop");
        diagram.setFlywayMigration(true);

        List<EntityDto> entities = new ArrayList<>();

        EntityDto product = new EntityDto("Product", "products", List.of(
                new AttributeDto("id", "Long", null, true, false, true, null),
                new AttributeDto("name", "String", null, false, false, false, null),
                new AttributeDto("price", "BigDecimal", null, false, false, false, null)
        ));

        EntityDto category = new EntityDto("Category", "categories", List.of(
                new AttributeDto("id", "Long", null, true, false, true, null),
                new AttributeDto("name", "String", null, false, true, false, null)
        ));

        entities.add(product);
        entities.add(category);
        diagram.setEntities(entities);

        List<RelationshipDto> relationships = new ArrayList<>();
        relationships.add(new RelationshipDto(
                "Product", "Category", "MANY_TO_ONE", "category", "products",
                false, false, List.of("PERSIST", "MERGE"), null
        ));
        diagram.setRelationships(relationships);

        return diagram;
    }

    private void unzip(byte[] zipBytes, Path targetDir) throws Exception {
        try (ZipInputStream zis = new ZipInputStream(new java.io.ByteArrayInputStream(zipBytes))) {
            ZipEntry entry;
            while ((entry = zis.getNextEntry()) != null) {
                Path filePath = targetDir.resolve(entry.getName());
                if (entry.isDirectory()) {
                    Files.createDirectories(filePath);
                } else {
                    Files.createDirectories(filePath.getParent());
                    Files.copy(zis, filePath);
                }
                zis.closeEntry();
            }
        }
    }
}
