package com.example.scaffy.service;

import com.example.scaffy.model.AttributeDto;
import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.EntityDto;
import com.example.scaffy.service.addon.DeployPipelineAddon;
import com.example.scaffy.service.addon.ProdProfilesAddon;
import com.example.scaffy.service.impl.SpringBootCodeGenerator;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.yaml.snakeyaml.Yaml;

import java.io.ByteArrayInputStream;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.*;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

import static org.junit.jupiter.api.Assertions.*;

/**
 * Test suite for Feature 7 - CI/CD and Deploy Pipeline.
 * Tests GENERATED OUTPUT ONLY (no Spring Boot context needed).
 */
public class DeployPipelineAddonTest {

    private final SpringBootCodeGenerator generator;

    public DeployPipelineAddonTest() {
        List<GeneratorAddon> addons = List.of(new DeployPipelineAddon(), new ProdProfilesAddon());
        this.generator = new SpringBootCodeGenerator(addons);
    }

    private DiagramDto createTestDiagram() {
        DiagramDto diagram = new DiagramDto();
        diagram.setProjectName("TestApp");
        diagram.setBasePackage("com.example.testapp");
        diagram.setTargetFramework("SPRING_BOOT");

        EntityDto entity = new EntityDto("Product", "products", List.of(
                new AttributeDto("id", "Long", null, true, false, true, null),
                new AttributeDto("name", "String", null, false, false, false, null),
                new AttributeDto("price", "Double", null, false, false, false, null)
        ));
        diagram.setEntities(List.of(entity));
        diagram.setRelationships(List.of());
        diagram.setGenerateTestStubs(false);
        diagram.setEnabledFeatures(new HashMap<>());
        return diagram;
    }

    @Test
    public void testGeneratedProjectWithDeployPipelineCompiles(@TempDir Path tempDir) throws Exception {
        DiagramDto diagram = createTestDiagram();
        diagram.getEnabledFeatures().put("deployPipeline", true);

        byte[] zipBytes = generator.generateZip(diagram);
        Path projectRoot = unzipToDirectory(zipBytes, tempDir);
        
        // Verify deploy files exist
        assertTrue(Files.exists(projectRoot.resolve(".github/workflows/deploy.yml")));
        assertTrue(Files.exists(projectRoot.resolve("fly.toml")));
        assertTrue(Files.exists(projectRoot.resolve("render.yaml")));
        assertTrue(Files.exists(projectRoot.resolve("DEPLOY.md")));

        // Verify project compiles
        ProcessBuilder pb = new ProcessBuilder("mvn", "clean", "compile")
                .directory(projectRoot.toFile())
                .redirectErrorStream(true);
        Process process = pb.start();
        String output = new String(process.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        int exitCode = process.waitFor();

        if (exitCode != 0) System.err.println(output);
        assertEquals(0, exitCode);
        assertTrue(output.contains("BUILD SUCCESS"));
    }

    @Test
    public void testNoPathCollisionWithDockerFileAndProdProfiles(@TempDir Path tempDir) throws Exception {
        DiagramDto diagram = createTestDiagram();
        diagram.getEnabledFeatures().put("dockerFile", true);
        diagram.getEnabledFeatures().put("prodProfiles", true);
        diagram.getEnabledFeatures().put("deployPipeline", true);

        byte[] zipBytes = generator.generateZip(diagram);
        Path projectRoot = unzipToDirectory(zipBytes, tempDir);

        // Verify all files exist without collision
        assertTrue(Files.exists(projectRoot.resolve("Dockerfile")));
        assertTrue(Files.exists(projectRoot.resolve("docker-compose.yml")));
        assertTrue(Files.exists(projectRoot.resolve(".github/workflows/ci.yml")));
        assertTrue(Files.exists(projectRoot.resolve(".env.example")));
        assertTrue(Files.exists(projectRoot.resolve(".github/workflows/deploy.yml")));
        assertTrue(Files.exists(projectRoot.resolve("fly.toml")));
        assertTrue(Files.exists(projectRoot.resolve("render.yaml")));
        assertTrue(Files.exists(projectRoot.resolve("DEPLOY.md")));
        assertTrue(Files.exists(projectRoot.resolve("src/main/resources/application-prod.properties")));

        ProcessBuilder pb = new ProcessBuilder("mvn", "clean", "compile")
                .directory(projectRoot.toFile())
                .redirectErrorStream(true);
        assertEquals(0, pb.start().waitFor());
    }

    @Test
    public void testGeneratedYamlFilesAreWellFormed(@TempDir Path tempDir) throws Exception {
        DiagramDto diagram = createTestDiagram();
        diagram.getEnabledFeatures().put("dockerFile", true);
        diagram.getEnabledFeatures().put("deployPipeline", true);

        byte[] zipBytes = generator.generateZip(diagram);
        Path projectRoot = unzipToDirectory(zipBytes, tempDir);

        Yaml yaml = new Yaml();

        // Test ci.yml
        Map<String, Object> ciParsed = yaml.load(Files.readString(projectRoot.resolve(".github/workflows/ci.yml")));
        assertEquals("CI", ciParsed.get("name"));
        assertTrue(ciParsed.containsKey("jobs"));

        // Test deploy.yml
        Map<String, Object> deployParsed = yaml.load(Files.readString(projectRoot.resolve(".github/workflows/deploy.yml")));
        assertEquals("Deploy", deployParsed.get("name"));
        assertTrue(deployParsed.containsKey("jobs"));
        
        @SuppressWarnings("unchecked")
        Map<String, Object> jobs = (Map<String, Object>) deployParsed.get("jobs");
        assertTrue(jobs.containsKey("build-and-deploy"));

        // Test render.yaml
        Map<String, Object> renderParsed = yaml.load(Files.readString(projectRoot.resolve("render.yaml")));
        assertTrue(renderParsed.containsKey("services"));
        
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> services = (List<Map<String, Object>>) renderParsed.get("services");
        assertEquals(2, services.size());

        // Test docker-compose.yml
        Map<String, Object> composeParsed = yaml.load(Files.readString(projectRoot.resolve("docker-compose.yml")));
        assertTrue(composeParsed.containsKey("services"));
    }

    @Test
    public void testFlyTomlIsWellFormed(@TempDir Path tempDir) throws Exception {
        DiagramDto diagram = createTestDiagram();
        diagram.getEnabledFeatures().put("deployPipeline", true);

        byte[] zipBytes = generator.generateZip(diagram);
        Path projectRoot = unzipToDirectory(zipBytes, tempDir);
        String content = Files.readString(projectRoot.resolve("fly.toml"));
        
        assertTrue(content.contains("app = "));
        assertTrue(content.contains("[build]"));
        assertTrue(content.contains("[http_service]"));
        assertTrue(content.contains("internal_port = 8080"));
        assertTrue(content.contains("SPRING_PROFILES_ACTIVE"));
        assertFalse(content.matches("(?i).*password\\s*=\\s*[\"'][^\"']+[\"'].*"));
    }

    @Test
    public void testIntegrationWithProdProfiles(@TempDir Path tempDir) throws Exception {
        DiagramDto diagram = createTestDiagram();
        diagram.getEnabledFeatures().put("prodProfiles", true);
        diagram.getEnabledFeatures().put("deployPipeline", true);

        byte[] zipBytes = generator.generateZip(diagram);
        Path projectRoot = unzipToDirectory(zipBytes, tempDir);

        String prodContent = Files.readString(projectRoot.resolve("src/main/resources/application-prod.properties"));
        assertTrue(prodContent.contains("${DB_URL:"));
        assertTrue(prodContent.contains("${DB_USERNAME:"));
        assertTrue(prodContent.contains("${DB_PASSWORD}"));

        String renderContent = Files.readString(projectRoot.resolve("render.yaml"));
        assertTrue(renderContent.contains("key: DB_URL"));
        assertTrue(renderContent.contains("key: DB_USERNAME"));
        assertTrue(renderContent.contains("key: DB_PASSWORD"));
        assertTrue(renderContent.contains("key: SPRING_PROFILES_ACTIVE"));

        String deployDoc = Files.readString(projectRoot.resolve("DEPLOY.md"));
        assertTrue(deployDoc.contains("DB_URL"));
        assertTrue(deployDoc.contains("DB_USERNAME"));
        assertTrue(deployDoc.contains("DB_PASSWORD"));
        assertTrue(deployDoc.contains("prodProfiles"));
    }

    @Test
    public void testNoSecretsInGeneratedFiles(@TempDir Path tempDir) throws Exception {
        DiagramDto diagram = createTestDiagram();
        diagram.getEnabledFeatures().put("dockerFile", true);
        diagram.getEnabledFeatures().put("deployPipeline", true);

        byte[] zipBytes = generator.generateZip(diagram);
        Path projectRoot = unzipToDirectory(zipBytes, tempDir);

        String deployContent = Files.readString(projectRoot.resolve(".github/workflows/deploy.yml"));
        assertTrue(deployContent.contains("${{ secrets."));
        assertFalse(deployContent.matches("(?i).*token:\\s*[a-z0-9]{20,}.*"));

        String flyContent = Files.readString(projectRoot.resolve("fly.toml"));
        assertFalse(flyContent.matches("(?i).*password\\s*=\\s*[\"'][^\"']+[\"'].*"));

        String renderContent = Files.readString(projectRoot.resolve("render.yaml"));
        assertTrue(renderContent.contains("fromDatabase:"));
    }

    @Test
    public void testDeployReadmeExplainsManualSteps(@TempDir Path tempDir) throws Exception {
        DiagramDto diagram = createTestDiagram();
        diagram.getEnabledFeatures().put("deployPipeline", true);

        byte[] zipBytes = generator.generateZip(diagram);
        Path projectRoot = unzipToDirectory(zipBytes, tempDir);
        String content = Files.readString(projectRoot.resolve("DEPLOY.md"));

        assertTrue(content.contains("Manual"));
        assertTrue(content.contains("fly launch") || content.contains("fly postgres create"));
        assertTrue(content.contains("Blueprint"));
        assertTrue(content.toLowerCase().contains("secret"));
        assertTrue(content.contains("GitHub"));
    }

    private Path unzipToDirectory(byte[] zipBytes, Path targetDir) throws Exception {
        Path projectRoot = null;
        try (ZipInputStream zis = new ZipInputStream(new ByteArrayInputStream(zipBytes))) {
            ZipEntry entry;
            while ((entry = zis.getNextEntry()) != null) {
                Path entryPath = targetDir.resolve(entry.getName());
                if (projectRoot == null) projectRoot = entryPath.getParent();
                
                if (entry.isDirectory()) {
                    Files.createDirectories(entryPath);
                } else {
                    Files.createDirectories(entryPath.getParent());
                    try (FileOutputStream fos = new FileOutputStream(entryPath.toFile())) {
                        zis.transferTo(fos);
                    }
                }
                zis.closeEntry();
            }
        }
        return projectRoot;
    }
}
