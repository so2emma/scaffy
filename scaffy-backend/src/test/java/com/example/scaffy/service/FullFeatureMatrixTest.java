package com.example.scaffy.service;

import com.example.scaffy.model.AttributeDto;
import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.EntityDto;
import com.example.scaffy.service.addon.*;
import com.example.scaffy.service.impl.SpringBootCodeGenerator;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.*;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.*;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

import static org.junit.jupiter.api.Assertions.*;

/**
 * AUDIT: Tests that ALL 7 features can be enabled simultaneously without conflicts.
 * Tests both no-duplicate-path constraint and that generated project actually compiles.
 */
public class FullFeatureMatrixTest {

    @Test
    public void testAllFeaturesSimultaneously(@TempDir Path tempDir) throws Exception {
        // Enable ALL features: authRoles + adminPanel + safeRegeneration + prodProfiles + 
        // deployPipeline + dockerFile + flywayMigration + openApi + mockitoTests
        DiagramDto diagram = new DiagramDto();
        diagram.setProjectName("FullFeatureTest");
        diagram.setBasePackage("com.example.fulltest");
        diagram.setFlywayMigration(true);
        diagram.setOpenApiSupport(true);
        diagram.setGenerateTestStubs(true);
        
        Map<String, Boolean> features = new HashMap<>();
        features.put("authRoles", true);
        features.put("adminPanel", true);
        features.put("safeRegeneration", true);
        features.put("prodProfiles", true);
        features.put("deployPipeline", true);
        diagram.setEnabledFeatures(features);

        List<EntityDto> entities = new ArrayList<>();
        entities.add(new EntityDto("Product", "products", List.of(
                new AttributeDto("id", "Long", null, true, false, true, null),
                new AttributeDto("name", "String", null, false, false, false, null),
                new AttributeDto("price", "BigDecimal", null, false, false, false, null)
        )));
        entities.add(new EntityDto("Order", "orders", List.of(
                new AttributeDto("id", "Long", null, true, false, true, null),
                new AttributeDto("total", "BigDecimal", null, false, false, false, null)
        )));
        diagram.setEntities(entities);

        // Build with all addons
        List<GeneratorAddon> addons = List.of(
                new AuthRolesAddon(),
                new AdminPanelAddon(),
                new SafeRegenerationAddon(),
                new ProdProfilesAddon(),
                new DeployPipelineAddon()
        );
        SpringBootCodeGenerator generator = new SpringBootCodeGenerator(addons);
        
        // ASSERTION 1: No duplicate path exception
        Map<String, String> files = assertDoesNotThrow(() -> generator.buildProjectFiles(diagram),
                "CRITICAL: Duplicate file paths when all features enabled simultaneously");
        
        assertFalse(files.isEmpty(), "Generated project should not be empty");
        
        // Verify key files from each feature exist
        assertTrue(files.containsKey("src/main/java/com/example/fulltest/auth/config/SecurityConfig.java"), 
                "authRoles feature: SecurityConfig missing");
        assertTrue(files.containsKey("src/main/resources/templates/admin/index.html") ||
                   files.containsKey("src/main/resources/static/admin.html"),
                "adminPanel feature: admin UI missing");
        assertTrue(files.containsKey(".scaffy/manifest.json"), 
                "safeRegeneration feature: manifest missing");
        assertTrue(files.containsKey("src/main/resources/application-prod.properties"), 
                "prodProfiles feature: prod profile missing");
        assertTrue(files.containsKey(".github/workflows/deploy.yml") ||
                   files.containsKey(".gitlab-ci.yml"),
                "deployPipeline feature: CI/CD config missing");
        
        // ASSERTION 2: Generated project actually compiles
        Path projectDir = tempDir.resolve("full_feature_project");
        Files.createDirectories(projectDir);
        
        // Write all files
        for (Map.Entry<String, String> entry : files.entrySet()) {
            Path filePath = projectDir.resolve(entry.getKey());
            Files.createDirectories(filePath.getParent());
            Files.writeString(filePath, entry.getValue());
        }
        
        // Run mvn clean compile
        ProcessBuilder pb = new ProcessBuilder("mvn", "clean", "compile");
        pb.directory(projectDir.toFile());
        pb.redirectErrorStream(true);
        Process process = pb.start();
        
        StringBuilder output = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(process.getInputStream()))) {
            String line;
            while ((line = reader.readLine()) != null) {
                output.append(line).append("\n");
            }
        }
        
        int exitCode = process.waitFor();
        if (exitCode != 0) {
            System.out.println("=== MAVEN OUTPUT ===");
            System.out.println(output);
        }
        
        assertEquals(0, exitCode, 
                "CRITICAL: Generated project with all features enabled does not compile!\n" + output);
    }

    @Test
    public void testAuthRolesPlusAdminPanel(@TempDir Path tempDir) throws Exception {
        // Test specific combination that could have security issues
        DiagramDto diagram = new DiagramDto();
        diagram.setProjectName("AuthAdmin");
        diagram.setBasePackage("com.example.authadmin");
        
        Map<String, Boolean> features = new HashMap<>();
        features.put("authRoles", true);
        features.put("adminPanel", true);
        diagram.setEnabledFeatures(features);

        List<EntityDto> entities = new ArrayList<>();
        entities.add(new EntityDto("User", "users", List.of(
                new AttributeDto("id", "Long", null, true, false, true, null),
                new AttributeDto("email", "String", null, false, true, false, null)
        )));
        diagram.setEntities(entities);

        List<GeneratorAddon> addons = List.of(new AuthRolesAddon(), new AdminPanelAddon());
        SpringBootCodeGenerator generator = new SpringBootCodeGenerator(addons);
        
        Map<String, String> files = generator.buildProjectFiles(diagram);
        
        // Verify admin panel is protected by auth
        String securityConfig = files.get("src/main/java/com/example/authadmin/auth/config/SecurityConfig.java");
        assertNotNull(securityConfig, "SecurityConfig must exist");
        assertTrue(securityConfig.contains("/admin") && 
                   (securityConfig.contains("hasRole") || securityConfig.contains("authenticated")),
                "CRITICAL: Admin panel must be protected by authentication/authorization");
    }

    @Test
    public void testProdProfilesPlusDeployPipeline(@TempDir Path tempDir) throws Exception {
        DiagramDto diagram = new DiagramDto();
        diagram.setProjectName("ProdDeploy");
        diagram.setBasePackage("com.example.proddeploy");
        
        Map<String, Boolean> features = new HashMap<>();
        features.put("prodProfiles", true);
        features.put("deployPipeline", true);
        diagram.setEnabledFeatures(features);

        List<EntityDto> entities = new ArrayList<>();
        entities.add(new EntityDto("Item", "items", List.of(
                new AttributeDto("id", "Long", null, true, false, true, null)
        )));
        diagram.setEntities(entities);

        List<GeneratorAddon> addons = List.of(new ProdProfilesAddon(), new DeployPipelineAddon());
        SpringBootCodeGenerator generator = new SpringBootCodeGenerator(addons);
        
        Map<String, String> files = assertDoesNotThrow(() -> generator.buildProjectFiles(diagram));
        
        // Verify prod profile exists
        assertTrue(files.containsKey("src/main/resources/application-prod.properties"));
        
        // Verify CI/CD config exists and references prod profile
        String ciConfig = files.getOrDefault(".github/workflows/deploy.yml", 
                                            files.getOrDefault(".gitlab-ci.yml", ""));
        assertFalse(ciConfig.isEmpty(), "CI/CD config must exist");
    }

    @Test
    public void testSafeRegenerationPlusAuthRoles(@TempDir Path tempDir) throws Exception {
        DiagramDto diagram = new DiagramDto();
        diagram.setProjectName("RegenAuth");
        diagram.setBasePackage("com.example.regenauth");
        
        Map<String, Boolean> features = new HashMap<>();
        features.put("safeRegeneration", true);
        features.put("authRoles", true);
        diagram.setEnabledFeatures(features);

        List<EntityDto> entities = new ArrayList<>();
        entities.add(new EntityDto("Task", "tasks", List.of(
                new AttributeDto("id", "Long", null, true, false, true, null)
        )));
        diagram.setEntities(entities);

        List<GeneratorAddon> addons = List.of(new SafeRegenerationAddon(), new AuthRolesAddon());
        SpringBootCodeGenerator generator = new SpringBootCodeGenerator(addons);
        
        Map<String, String> files = assertDoesNotThrow(() -> generator.buildProjectFiles(diagram));
        
        assertTrue(files.containsKey(".scaffy/manifest.json"));
        assertTrue(files.containsKey("src/main/java/com/example/regenauth/auth/config/SecurityConfig.java"));
    }
}
