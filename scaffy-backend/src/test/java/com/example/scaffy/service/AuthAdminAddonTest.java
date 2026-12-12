package com.example.scaffy.service;

import com.example.scaffy.model.*;
import com.example.scaffy.service.addon.AdminPanelAddon;
import com.example.scaffy.service.addon.AuthRolesAddon;
import com.example.scaffy.service.impl.SpringBootCodeGenerator;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.*;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.TimeUnit;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

import static org.junit.jupiter.api.Assertions.*;

/**
 * End-to-end tests verifying that generated projects with authRoles and adminPanel features compile.
 */
public class AuthAdminAddonTest {

    private final CodeGeneratorService codeGeneratorService;

    public AuthAdminAddonTest() {
        // Initialize with all addons loaded
        List<GeneratorAddon> addons = List.of(new AuthRolesAddon(), new AdminPanelAddon());
        SpringBootCodeGenerator generator = new SpringBootCodeGenerator(addons);
        this.codeGeneratorService = new CodeGeneratorService(List.of(generator));
    }

    @Test
    public void testAuthRolesAddonGeneratesCompilingProject(@TempDir Path tempDir) throws Exception {
        DiagramDto diagram = buildTestDiagram();
        diagram.setEnabledFeatures(Map.of("authRoles", true));

        // Generate and unzip
        byte[] zipBytes = codeGeneratorService.generateZip(diagram);
        assertNotNull(zipBytes);
        assertTrue(zipBytes.length > 0);

        unzip(zipBytes, tempDir);
        Path projectRoot = tempDir.resolve("test_system");
        assertTrue(Files.exists(projectRoot), "Project folder should exist");

        // Verify auth files were generated
        assertTrue(Files.exists(projectRoot.resolve("src/main/java/com/example/test/auth/entity/User.java")), "User entity should exist");
        assertTrue(Files.exists(projectRoot.resolve("src/main/java/com/example/test/auth/entity/Role.java")), "Role entity should exist");
        assertTrue(Files.exists(projectRoot.resolve("src/main/java/com/example/test/auth/config/SecurityConfig.java")), "SecurityConfig should exist");
        assertTrue(Files.exists(projectRoot.resolve("src/main/java/com/example/test/auth/security/JwtTokenProvider.java")), "JwtTokenProvider should exist");
        assertTrue(Files.exists(projectRoot.resolve("src/main/java/com/example/test/auth/controller/AuthController.java")), "AuthController should exist");

        // Verify pom.xml contains Spring Security dependencies
        String pomContent = Files.readString(projectRoot.resolve("pom.xml"));
        assertTrue(pomContent.contains("spring-boot-starter-security"), "pom.xml should contain spring-security dependency");
        assertTrue(pomContent.contains("jjwt-api"), "pom.xml should contain jjwt dependency");

        // Verify application.properties contains JWT configuration
        String propsContent = Files.readString(projectRoot.resolve("src/main/resources/application.properties"));
        assertTrue(propsContent.contains("jwt.secret"), "application.properties should contain jwt.secret");
        assertTrue(propsContent.contains("JWT_SECRET"), "JWT secret should use environment variable");

        // Run Maven compile on the generated project
        System.out.println("Running 'mvn clean compile' on authRoles-enabled project in: " + projectRoot);
        int exitCode = runMavenCommand(projectRoot, "clean", "compile");
        assertEquals(0, exitCode, "Maven compilation failed for authRoles-enabled project!");
    }

    @Test
    public void testAuthRolesWithFlywayMigration(@TempDir Path tempDir) throws Exception {
        DiagramDto diagram = buildTestDiagram();
        diagram.setFlywayMigration(true);
        diagram.setEnabledFeatures(Map.of("authRoles", true));

        byte[] zipBytes = codeGeneratorService.generateZip(diagram);
        unzip(zipBytes, tempDir);
        Path projectRoot = tempDir.resolve("test_system");

        // Verify Flyway migration for auth tables exists
        Path authMigration = projectRoot.resolve("src/main/resources/db/migration/V2__auth_tables.sql");
        assertTrue(Files.exists(authMigration), "V2__auth_tables.sql migration should exist");

        String migrationContent = Files.readString(authMigration);
        assertTrue(migrationContent.contains("CREATE TABLE auth_users"), "Migration should create auth_users table");
        assertTrue(migrationContent.contains("CREATE TABLE auth_roles"), "Migration should create auth_roles table");
        assertTrue(migrationContent.contains("CREATE TABLE auth_user_roles"), "Migration should create auth_user_roles join table");

        // With Flyway, ddl-auto should be validate
        String propsContent = Files.readString(projectRoot.resolve("src/main/resources/application.properties"));
        assertTrue(propsContent.contains("ddl-auto=validate"), "With Flyway enabled, ddl-auto should be validate");

        System.out.println("Running 'mvn clean compile' on authRoles+Flyway project in: " + projectRoot);
        int exitCode = runMavenCommand(projectRoot, "clean", "compile");
        assertEquals(0, exitCode, "Maven compilation failed for authRoles+Flyway project!");
    }

    @Test
    public void testAdminPanelWithAuthRoles(@TempDir Path tempDir) throws Exception {
        DiagramDto diagram = buildTestDiagram();
        diagram.setEnabledFeatures(Map.of("authRoles", true, "adminPanel", true));

        byte[] zipBytes = codeGeneratorService.generateZip(diagram);
        assertNotNull(zipBytes);
        assertTrue(zipBytes.length > 0);

        unzip(zipBytes, tempDir);
        Path projectRoot = tempDir.resolve("test_system");

        // Verify admin files were generated
        assertTrue(Files.exists(projectRoot.resolve("src/main/java/com/example/test/admin/AdminController.java")), "AdminController should exist");
        assertTrue(Files.exists(projectRoot.resolve("src/main/resources/static/admin.html")), "admin.html should exist");

        // Verify admin.html is valid HTML with accessibility features
        String adminHtml = Files.readString(projectRoot.resolve("src/main/resources/static/admin.html"));
        assertTrue(adminHtml.contains("<!DOCTYPE html>"), "admin.html should be valid HTML");
        assertTrue(adminHtml.contains("aria-label"), "admin.html should have aria-labels for accessibility");
        assertTrue(adminHtml.contains("escapeHtml"), "admin.html should escape HTML to prevent XSS");

        // Verify AdminController references the test entities
        String adminController = Files.readString(projectRoot.resolve("src/main/java/com/example/test/admin/AdminController.java"));
        assertTrue(adminController.contains("Product"), "AdminController should reference Product entity");
        assertTrue(adminController.contains("Category"), "AdminController should reference Category entity");
        assertTrue(adminController.contains("@PreAuthorize(\"hasRole('ADMIN')\")"), "AdminController should require ADMIN role");

        System.out.println("Running 'mvn clean compile' on authRoles+adminPanel project in: " + projectRoot);
        int exitCode = runMavenCommand(projectRoot, "clean", "compile");
        assertEquals(0, exitCode, "Maven compilation failed for authRoles+adminPanel project!");
    }

    @Test
    public void testAdminPanelRequiresAuthRoles(@TempDir Path tempDir) {
        DiagramDto diagram = buildTestDiagram();
        // Try to enable adminPanel without authRoles
        diagram.setEnabledFeatures(Map.of("adminPanel", true));

        // Should throw an exception because adminPanel requires authRoles
        IllegalStateException exception = assertThrows(IllegalStateException.class, () -> {
            codeGeneratorService.generateZip(diagram);
        });

        assertTrue(exception.getMessage().contains("authRoles"), 
                "Exception should mention that authRoles is required");
    }

    @Test
    public void testAllFeaturesEnabled(@TempDir Path tempDir) throws Exception {
        DiagramDto diagram = buildTestDiagram();
        diagram.setFlywayMigration(true);
        diagram.setEnabledFeatures(Map.of(
                "authRoles", true,
                "adminPanel", true,
                "openApi", true,
                "dockerFile", true
        ));

        byte[] zipBytes = codeGeneratorService.generateZip(diagram);
        unzip(zipBytes, tempDir);
        Path projectRoot = tempDir.resolve("test_system");

        // Verify all files exist
        assertTrue(Files.exists(projectRoot.resolve("src/main/java/com/example/test/auth/entity/User.java")));
        assertTrue(Files.exists(projectRoot.resolve("src/main/java/com/example/test/auth/config/SecurityConfig.java")));
        assertTrue(Files.exists(projectRoot.resolve("src/main/java/com/example/test/admin/AdminController.java")));
        assertTrue(Files.exists(projectRoot.resolve("src/main/resources/static/admin.html")));
        assertTrue(Files.exists(projectRoot.resolve("src/main/resources/db/migration/V2__auth_tables.sql")));
        assertTrue(Files.exists(projectRoot.resolve("Dockerfile")));

        System.out.println("Running 'mvn clean compile' on full-featured project in: " + projectRoot);
        int exitCode = runMavenCommand(projectRoot, "clean", "compile");
        assertEquals(0, exitCode, "Maven compilation failed for full-featured project!");
    }

    @Test
    public void testEntityIdTypesHandledCorrectly(@TempDir Path tempDir) throws Exception {
        // Test with different ID types (Long, Integer, UUID)
        DiagramDto diagram = new DiagramDto();
        diagram.setProjectName("IdTypeTest");
        diagram.setBasePackage("com.example.idtest");

        List<EntityDto> entities = new ArrayList<>();

        // Entity with Long ID
        entities.add(new EntityDto("Product", "products", List.of(
                new AttributeDto("id", "Long", null, true, false, true, null),
                new AttributeDto("name", "String", null, false, false, false, null)
        )));

        // Entity with Integer ID
        entities.add(new EntityDto("Category", "categories", List.of(
                new AttributeDto("id", "Integer", null, true, false, true, null),
                new AttributeDto("name", "String", null, false, false, false, null)
        )));

        // Entity with UUID ID
        entities.add(new EntityDto("Order", "orders", List.of(
                new AttributeDto("id", "UUID", null, true, false, true, null),
                new AttributeDto("status", "String", null, false, false, false, null)
        )));

        diagram.setEntities(entities);
        diagram.setRelationships(List.of());
        diagram.setEnabledFeatures(Map.of("authRoles", true, "adminPanel", true));

        byte[] zipBytes = codeGeneratorService.generateZip(diagram);
        unzip(zipBytes, tempDir);
        Path projectRoot = tempDir.resolve("id_type_test");

        // Verify AdminController handles all ID types
        String adminController = Files.readString(projectRoot.resolve("src/main/java/com/example/idtest/admin/AdminController.java"));
        assertTrue(adminController.contains("Long"), "AdminController should handle Long IDs");
        assertTrue(adminController.contains("Integer"), "AdminController should handle Integer IDs");
        assertTrue(adminController.contains("UUID"), "AdminController should handle UUID IDs");

        System.out.println("Running 'mvn clean compile' on ID types project in: " + projectRoot);
        int exitCode = runMavenCommand(projectRoot, "clean", "compile");
        assertEquals(0, exitCode, "Maven compilation failed for project with mixed ID types!");
    }

    private DiagramDto buildTestDiagram() {
        DiagramDto diagram = new DiagramDto();
        diagram.setProjectName("TestSystem");
        diagram.setBasePackage("com.example.test");

        List<EntityDto> entities = new ArrayList<>();

        // Product entity
        EntityDto product = new EntityDto("Product", "products", List.of(
                new AttributeDto("id", "Long", null, true, false, true, null),
                new AttributeDto("name", "String", null, false, false, false, null),
                new AttributeDto("price", "Double", null, false, true, false, null)
        ));

        // Category entity
        EntityDto category = new EntityDto("Category", "categories", List.of(
                new AttributeDto("id", "Long", null, true, false, true, null),
                new AttributeDto("name", "String", null, false, false, false, null)
        ));

        entities.add(product);
        entities.add(category);
        diagram.setEntities(entities);

        // Relationship: MANY_TO_ONE from Product to Category
        List<RelationshipDto> relationships = new ArrayList<>();
        relationships.add(new RelationshipDto(
                "Product", "Category", "MANY_TO_ONE", "category", "products",
                false, true, List.of("PERSIST", "MERGE"), null
        ));
        diagram.setRelationships(relationships);

        return diagram;
    }

    private void unzip(byte[] zipBytes, Path destDir) throws IOException {
        try (ByteArrayInputStream bais = new ByteArrayInputStream(zipBytes);
             ZipInputStream zis = new ZipInputStream(bais)) {
            ZipEntry entry;
            while ((entry = zis.getNextEntry()) != null) {
                Path filePath = destDir.resolve(entry.getName());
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

    private int runMavenCommand(Path projectRoot, String... goals) throws Exception {
        List<String> command = new ArrayList<>();
        command.add("mvn");
        command.addAll(Arrays.asList(goals));

        ProcessBuilder pb = new ProcessBuilder(command);
        pb.directory(projectRoot.toFile());
        pb.redirectErrorStream(true);
        Process process = pb.start();

        // Print maven output for debugging
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(process.getInputStream()))) {
            String line;
            while ((line = reader.readLine()) != null) {
                System.out.println("[Maven]: " + line);
            }
        }

        boolean finished = process.waitFor(120, TimeUnit.SECONDS);
        assertTrue(finished, "Maven build timed out after 120 seconds");

        return process.exitValue();
    }
}
