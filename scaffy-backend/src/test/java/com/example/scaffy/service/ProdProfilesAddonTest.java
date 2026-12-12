package com.example.scaffy.service;

import com.example.scaffy.model.AttributeDto;
import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.EntityDto;
import com.example.scaffy.service.addon.AuthRolesAddon;
import com.example.scaffy.service.addon.ProdProfilesAddon;
import com.example.scaffy.service.impl.SpringBootCodeGenerator;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

import static org.junit.jupiter.api.Assertions.*;

/**
 * Tests for ProdProfilesAddon verifying profile generation and PostgreSQL configuration.
 */
public class ProdProfilesAddonTest {

    private final CodeGeneratorService codeGeneratorService;

    public ProdProfilesAddonTest() {
        List<GeneratorAddon> addons = List.of(new ProdProfilesAddon(), new AuthRolesAddon());
        SpringBootCodeGenerator generator = new SpringBootCodeGenerator(addons);
        this.codeGeneratorService = new CodeGeneratorService(List.of(generator));
    }

    @Test
    public void testProdProfilesAddonGeneratesProfileFiles(@TempDir Path tempDir) throws Exception {
        DiagramDto diagram = buildTestDiagram();
        diagram.setEnabledFeatures(Map.of("prodProfiles", true));

        byte[] zipBytes = codeGeneratorService.generateZip(diagram);
        assertNotNull(zipBytes);
        assertTrue(zipBytes.length > 0);

        unzip(zipBytes, tempDir);
        Path projectRoot = tempDir.resolve("test_system");

        // Verify profile files were generated
        Path devProps = projectRoot.resolve("src/main/resources/application-dev.properties");
        Path prodProps = projectRoot.resolve("src/main/resources/application-prod.properties");

        assertTrue(Files.exists(devProps), "application-dev.properties should exist");
        assertTrue(Files.exists(prodProps), "application-prod.properties should exist");

        // Verify dev profile contains H2 config
        String devContent = Files.readString(devProps);
        assertTrue(devContent.contains("jdbc:h2:mem"), "Dev profile should use H2");
        assertTrue(devContent.contains("H2Dialect"), "Dev profile should use H2Dialect");
        assertTrue(devContent.contains("h2.console.enabled=true"), "H2 console should be enabled in dev");

        // Verify prod profile contains PostgreSQL config
        String prodContent = Files.readString(prodProps);
        assertTrue(prodContent.contains("postgresql"), "Prod profile should use PostgreSQL");
        assertTrue(prodContent.contains("PostgreSQLDialect"), "Prod profile should use PostgreSQLDialect");
        assertTrue(prodContent.contains("DB_URL"), "Prod profile should use DB_URL env var");
        assertTrue(prodContent.contains("DB_USERNAME"), "Prod profile should use DB_USERNAME env var");
        assertTrue(prodContent.contains("DB_PASSWORD"), "Prod profile should use DB_PASSWORD env var");
        assertTrue(prodContent.contains("h2.console.enabled=false"), "H2 console should be disabled in prod");
        assertFalse(prodContent.contains("show-sql=true"), "SQL logging should be off in prod");
    }

    @Test
    public void testProdProfilesWithFlywayEnabled(@TempDir Path tempDir) throws Exception {
        DiagramDto diagram = buildTestDiagram();
        diagram.setFlywayMigration(true);
        diagram.setEnabledFeatures(Map.of("prodProfiles", true));

        byte[] zipBytes = codeGeneratorService.generateZip(diagram);
        unzip(zipBytes, tempDir);
        Path projectRoot = tempDir.resolve("test_system");

        Path prodProps = projectRoot.resolve("src/main/resources/application-prod.properties");
        String prodContent = Files.readString(prodProps);

        assertTrue(prodContent.contains("ddl-auto=validate"), "With Flyway, prod should use ddl-auto=validate");
        assertTrue(prodContent.contains("flyway.enabled=true"), "Flyway should be enabled");
        assertTrue(prodContent.contains("flyway.locations"), "Flyway locations should be configured");
    }

    @Test
    public void testProdProfilesWithoutFlyway(@TempDir Path tempDir) throws Exception {
        DiagramDto diagram = buildTestDiagram();
        diagram.setFlywayMigration(false);
        diagram.setEnabledFeatures(Map.of("prodProfiles", true));

        byte[] zipBytes = codeGeneratorService.generateZip(diagram);
        unzip(zipBytes, tempDir);
        Path projectRoot = tempDir.resolve("test_system");

        Path prodProps = projectRoot.resolve("src/main/resources/application-prod.properties");
        String prodContent = Files.readString(prodProps);

        assertTrue(prodContent.contains("ddl-auto=none"), "Without Flyway, prod should use ddl-auto=none");
        assertTrue(prodContent.contains("flyway.enabled=false"), "Flyway should be disabled");
    }

    @Test
    public void testPostgresDriverInPom(@TempDir Path tempDir) throws Exception {
        DiagramDto diagram = buildTestDiagram();
        diagram.setEnabledFeatures(Map.of("prodProfiles", true));

        byte[] zipBytes = codeGeneratorService.generateZip(diagram);
        unzip(zipBytes, tempDir);
        Path projectRoot = tempDir.resolve("test_system");

        Path pom = projectRoot.resolve("pom.xml");
        String pomContent = Files.readString(pom);

        assertTrue(pomContent.contains("org.postgresql"), "pom.xml should contain PostgreSQL dependency");
        assertTrue(pomContent.contains("postgresql"), "pom.xml should contain postgresql artifact");
    }

    @Test
    public void testMainApplicationPropertiesHasProfileComment(@TempDir Path tempDir) throws Exception {
        DiagramDto diagram = buildTestDiagram();
        diagram.setEnabledFeatures(Map.of("prodProfiles", true));

        byte[] zipBytes = codeGeneratorService.generateZip(diagram);
        unzip(zipBytes, tempDir);
        Path projectRoot = tempDir.resolve("test_system");

        Path mainProps = projectRoot.resolve("src/main/resources/application.properties");
        String content = Files.readString(mainProps);

        assertTrue(content.contains("Multi-profile configuration"), "Main properties should mention profiles");
        assertTrue(content.contains("application-dev.properties"), "Should mention dev profile");
        assertTrue(content.contains("application-prod.properties"), "Should mention prod profile");
        assertTrue(content.contains("spring.profiles.active"), "Should mention how to activate profiles");
    }

    @Test
    public void testGeneratedProjectCompiles(@TempDir Path tempDir) throws Exception {
        DiagramDto diagram = buildTestDiagram();
        diagram.setEnabledFeatures(Map.of("prodProfiles", true));

        byte[] zipBytes = codeGeneratorService.generateZip(diagram);
        unzip(zipBytes, tempDir);
        Path projectRoot = tempDir.resolve("test_system");

        System.out.println("Running 'mvn clean compile' on prodProfiles-enabled project in: " + projectRoot);
        int exitCode = runMavenCommand(projectRoot, "clean", "compile");
        assertEquals(0, exitCode, "Maven compilation failed for prodProfiles-enabled project!");
    }

    @Test
    public void testProdProfilesWithAllFeatures(@TempDir Path tempDir) throws Exception {
        DiagramDto diagram = buildTestDiagram();
        diagram.setFlywayMigration(true);
        diagram.setEnabledFeatures(Map.of(
                "prodProfiles", true,
                "authRoles", true,
                "openApi", true,
                "mockitoTests", true
        ));

        byte[] zipBytes = codeGeneratorService.generateZip(diagram);
        unzip(zipBytes, tempDir);
        Path projectRoot = tempDir.resolve("test_system");

        // Verify all expected files exist
        assertTrue(Files.exists(projectRoot.resolve("src/main/resources/application-dev.properties")));
        assertTrue(Files.exists(projectRoot.resolve("src/main/resources/application-prod.properties")));
        assertTrue(Files.exists(projectRoot.resolve("src/main/java/com/example/test/auth/entity/User.java")));

        System.out.println("Running 'mvn clean compile' on full-featured project with prodProfiles in: " + projectRoot);
        int exitCode = runMavenCommand(projectRoot, "clean", "compile");
        assertEquals(0, exitCode, "Maven compilation failed for full-featured project!");
    }

    @Test
    public void testProdProfileAddonOrder() {
        ProdProfilesAddon addon = new ProdProfilesAddon();
        assertEquals(40, addon.order(), "ProdProfilesAddon should run before auth (50)");
    }

    @Test
    public void testProdProfileFeatureAdvertisement() {
        ProdProfilesAddon addon = new ProdProfilesAddon();
        
        assertEquals("prodProfiles", addon.id());
        assertTrue(addon.appliesTo("SPRING_BOOT"));
        assertFalse(addon.appliesTo("DJANGO"));
        
        List<com.example.scaffy.model.FeatureDescriptor> features = addon.features();
        assertEquals(1, features.size());
        
        com.example.scaffy.model.FeatureDescriptor feature = features.get(0);
        assertEquals("prodProfiles", feature.id());
        assertEquals("PostgreSQL Production Profile", feature.label());
        assertTrue(feature.description().contains("PostgreSQL"));
        assertTrue(feature.description().contains("production"));
    }

    // Helper methods

    private DiagramDto buildTestDiagram() {
        List<AttributeDto> productAttrs = List.of(
                new AttributeDto("id", "Long", null, true, false, false, null),
                new AttributeDto("name", "String", null, false, false, false, null),
                new AttributeDto("price", "BigDecimal", null, false, false, false, null)
        );

        EntityDto product = new EntityDto("Product", null, new ArrayList<>(productAttrs));

        DiagramDto diagram = new DiagramDto("test_system", "com.example.test", 
                new ArrayList<>(List.of(product)), new ArrayList<>());
        diagram.setTargetFramework("SPRING_BOOT");
        diagram.setEnabledFeatures(new HashMap<>());
        
        return diagram;
    }

    private void unzip(byte[] zipBytes, Path destDir) throws IOException {
        try (ZipInputStream zis = new ZipInputStream(new java.io.ByteArrayInputStream(zipBytes))) {
            ZipEntry entry;
            while ((entry = zis.getNextEntry()) != null) {
                Path entryPath = destDir.resolve(entry.getName());
                if (entry.isDirectory()) {
                    Files.createDirectories(entryPath);
                } else {
                    Files.createDirectories(entryPath.getParent());
                    Files.copy(zis, entryPath);
                }
                zis.closeEntry();
            }
        }
    }

    private int runMavenCommand(Path projectRoot, String... goals) throws Exception {
        List<String> command = new ArrayList<>();
        String os = System.getProperty("os.name").toLowerCase();
        
        if (os.contains("win")) {
            command.add("cmd.exe");
            command.add("/c");
            command.add("mvn.cmd");
        } else {
            command.add("mvn");
        }
        
        command.addAll(List.of(goals));

        ProcessBuilder pb = new ProcessBuilder(command);
        pb.directory(projectRoot.toFile());
        pb.environment().put("JAVA_HOME", System.getProperty("java.home"));
        
        Process process = pb.start();

        // Consume output to prevent blocking
        new Thread(() -> {
            try (BufferedReader reader = new BufferedReader(new InputStreamReader(process.getInputStream()))) {
                String line;
                while ((line = reader.readLine()) != null) {
                    if (line.contains("ERROR") || line.contains("BUILD SUCCESS") || line.contains("BUILD FAILURE")) {
                        System.out.println("[Maven]: " + line);
                    }
                }
            } catch (IOException e) {
                e.printStackTrace();
            }
        }).start();

        new Thread(() -> {
            try (BufferedReader reader = new BufferedReader(new InputStreamReader(process.getErrorStream()))) {
                String line;
                while ((line = reader.readLine()) != null) {
                    System.err.println("[Maven Error]: " + line);
                }
            } catch (IOException e) {
                e.printStackTrace();
            }
        }).start();

        boolean finished = process.waitFor(5, TimeUnit.MINUTES);
        if (!finished) {
            process.destroyForcibly();
            throw new RuntimeException("Maven command timed out after 5 minutes");
        }

        return process.exitValue();
    }
}
