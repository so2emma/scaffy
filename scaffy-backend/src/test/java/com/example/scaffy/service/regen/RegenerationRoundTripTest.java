package com.example.scaffy.service.regen;

import com.example.scaffy.model.AttributeDto;
import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.EntityDto;
import com.example.scaffy.model.RelationshipDto;
import com.example.scaffy.service.impl.SpringBootCodeGenerator;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.*;
import java.util.concurrent.TimeUnit;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

import static org.junit.jupiter.api.Assertions.*;

/**
 * Full round-trip test: generate, modify, regenerate, verify custom code survived.
 * This is THE critical test that proves the entire safe regeneration feature works.
 */
public class RegenerationRoundTripTest {

    private final SpringBootCodeGenerator generator;
    private final RegenerationEngine engine = new RegenerationEngine();
    private final ObjectMapper objectMapper = new ObjectMapper();

    public RegenerationRoundTripTest() {
        // Manually instantiate addons and inject into generator
        List<com.example.scaffy.service.GeneratorAddon> addons = List.of(
                new com.example.scaffy.service.addon.SafeRegenerationAddon()
        );
        this.generator = new SpringBootCodeGenerator(addons);
    }

    @Test
    public void testFullRegenerationRoundTrip(@TempDir Path tempDir) throws Exception {
        // STEP 1: Generate initial project from diagram A (Product + Category)
        DiagramDto diagramA = createInitialDiagram();
        diagramA.setEnabledFeatures(Map.of("safeRegeneration", true));

        byte[] zipA = generator.generateZip(diagramA);
        Path projectA = tempDir.resolve("round1");
        unzip(zipA, projectA);
        Path projectRootA = projectA.resolve("online_shop");
        
        // Read initial files
        Map<String, String> initialFiles = readAllFiles(projectRootA);
        String manifestJsonA = initialFiles.get(".scaffy/manifest.json");
        assertNotNull(manifestJsonA, "Initial manifest should exist");
        ProjectManifest manifestA = objectMapper.readValue(manifestJsonA, ProjectManifest.class);

        // STEP 2: Simulate developer modifications
        // 2a. Modify a generated file (ServiceImpl - add a comment)
        String productServicePath = "src/main/java/com/example/shop/service/impl/ProductServiceImpl.java";
        String originalServiceImpl = initialFiles.get(productServicePath);
        assertNotNull(originalServiceImpl);
        
        // Simply add a developer comment to mark it as modified
        String modifiedServiceImpl = originalServiceImpl.replace(
                "public class ProductServiceImpl implements ProductService {",
                "public class ProductServiceImpl implements ProductService {\n    // DEVELOPER_MODIFIED: This service was customized\n"
        );
        initialFiles.put(productServicePath, modifiedServiceImpl);
        
        // 2b. Modify a file WITHOUT any special handling (Controller)
        String controllerPath = "src/main/java/com/example/shop/controller/ProductController.java";
        String originalController = initialFiles.get(controllerPath);
        assertNotNull(originalController);
        String modifiedController = originalController + "\n// Developer comment: do not lose this!";
        initialFiles.put(controllerPath, modifiedController);
        
        // 2c. Add a completely new file (developer-created utility)
        String customUtilPath = "src/main/java/com/example/shop/util/CustomUtil.java";
        String customUtil = "package com.example.shop.util;\n\npublic class CustomUtil {\n    // Custom code\n}\n";
        initialFiles.put(customUtilPath, customUtil);

        // STEP 3: Change the diagram (add entity + add attribute)
        DiagramDto diagramB = createInitialDiagram();
        diagramB.setEnabledFeatures(Map.of("safeRegeneration", true));
        
        // Add new entity: Order
        EntityDto order = new EntityDto("Order", "orders", List.of(
                new AttributeDto("id", "Long", null, true, false, true, null),
                new AttributeDto("orderNumber", "String", null, false, false, false, null)
        ));
        diagramB.getEntities().add(order);
        
        // Add new attribute to Product: description
        EntityDto productB = diagramB.getEntities().get(0); // Product
        List<AttributeDto> attrs = new ArrayList<>(productB.getAttributes());
        attrs.add(new AttributeDto("description", "String", null, false, false, false, null));
        productB.setAttributes(attrs);

        // STEP 4: Regenerate through the engine
        Map<String, String> newFiles = generator.buildProjectFiles(diagramB);
        String manifestJsonB = newFiles.get(".scaffy/manifest.json");
        ProjectManifest manifestB = objectMapper.readValue(manifestJsonB, ProjectManifest.class);
        
        RegenerationResult result = engine.regenerate(manifestA, initialFiles, newFiles, manifestB);

        // STEP 5: Verify results
        Map<String, String> mergedFiles = result.files();
        
        // 5a. Modified ServiceImpl should be PRESERVED (we changed it)
        String mergedServiceImpl = mergedFiles.get(productServicePath);
        assertNotNull(mergedServiceImpl, "ProductServiceImpl should exist after merge");
        assertTrue(mergedServiceImpl.contains("DEVELOPER_MODIFIED"),
                "Developer comment should survive because file was preserved");
        
        // Verify action report
        Optional<RegenerationResult.FileAction> serviceAction = result.actions().stream()
                .filter(a -> a.path().equals(productServicePath))
                .findFirst();
        assertTrue(serviceAction.isPresent());
        // Should be PRESERVED because we modified it
        assertEquals(RegenerationResult.ActionType.PRESERVED, serviceAction.get().action(),
                "Modified ServiceImpl should be PRESERVED");
        
        // 5b. Modified controller should be PRESERVED
        String mergedController = mergedFiles.get(controllerPath);
        assertNotNull(mergedController);
        assertTrue(mergedController.contains("// Developer comment: do not lose this!"),
                "Developer comment should survive because file was preserved");
        
        Optional<RegenerationResult.FileAction> controllerAction = result.actions().stream()
                .filter(a -> a.path().equals(controllerPath))
                .findFirst();
        assertTrue(controllerAction.isPresent());
        assertEquals(RegenerationResult.ActionType.PRESERVED, controllerAction.get().action());
        
        // 5c. Developer-added file should be untouched
        assertTrue(mergedFiles.containsKey(customUtilPath), "Custom utility should survive");
        assertEquals(customUtil, mergedFiles.get(customUtilPath),
                "Custom utility content should be unchanged");
        
        Optional<RegenerationResult.FileAction> customUtilAction = result.actions().stream()
                .filter(a -> a.path().equals(customUtilPath))
                .findFirst();
        assertTrue(customUtilAction.isPresent());
        assertEquals(RegenerationResult.ActionType.DEVELOPER_ADDED, customUtilAction.get().action());
        
        // 5d. New entity should be present
        String orderServicePath = "src/main/java/com/example/shop/service/impl/OrderServiceImpl.java";
        assertTrue(mergedFiles.containsKey(orderServicePath), "New Order entity should be generated");
        
        Optional<RegenerationResult.FileAction> orderAction = result.actions().stream()
                .filter(a -> a.path().equals(orderServicePath))
                .findFirst();
        assertTrue(orderAction.isPresent());
        assertEquals(RegenerationResult.ActionType.ADDED, orderAction.get().action());
        
        // 5e. New attribute should be in Product entity (but old ServiceImpl preserved means old Product)
        String productEntityPath = "src/main/java/com/example/shop/entity/Product.java";
        String productEntity = mergedFiles.get(productEntityPath);
        assertNotNull(productEntity);
        // Product entity was not modified, so it should have the new description field
        assertTrue(productEntity.contains("description"), "New attribute should be in Product entity");
        
        // Verify Product entity was OVERWRITTEN (not modified by developer)
        Optional<RegenerationResult.FileAction> productEntityAction = result.actions().stream()
                .filter(a -> a.path().equals(productEntityPath))
                .findFirst();
        assertTrue(productEntityAction.isPresent());
        assertEquals(RegenerationResult.ActionType.OVERWRITTEN, productEntityAction.get().action(),
                "Unmodified Product entity should be overwritten with new version");

        // STEP 6: Write merged files and verify project STILL compiles
        Path projectB = tempDir.resolve("round2");
        Files.createDirectories(projectB);
        Path projectRootB = projectB.resolve("online_shop");
        writeFiles(projectRootB, mergedFiles);
        
        System.out.println("\nRunning 'mvn clean compile' on REGENERATED project...");
        ProcessBuilder pb = new ProcessBuilder("mvn", "clean", "compile");
        pb.directory(projectRootB.toFile());
        pb.redirectErrorStream(true);
        Process process = pb.start();

        try (BufferedReader reader = new BufferedReader(new InputStreamReader(process.getInputStream()))) {
            String line;
            while ((line = reader.readLine()) != null) {
                System.out.println("[Maven regen]: " + line);
            }
        }

        boolean finished = process.waitFor(90, TimeUnit.SECONDS);
        assertTrue(finished, "Maven build timed out");
        assertEquals(0, process.exitValue(),
                "Regenerated project should compile!");
    }

    @Test
    public void testFileHasherIsDeterministic() {
        String content = "hello world";
        String hash1 = FileHasher.sha256(content);
        String hash2 = FileHasher.sha256(content);
        assertEquals(hash1, hash2, "Hash should be deterministic");
        
        String differentContent = "hello world!";
        String hash3 = FileHasher.sha256(differentContent);
        assertNotEquals(hash1, hash3, "Different content should produce different hash");
    }

    private DiagramDto createInitialDiagram() {
        DiagramDto diagram = new DiagramDto();
        diagram.setProjectName("OnlineShop");
        diagram.setBasePackage("com.example.shop");
        diagram.setFlywayMigration(false); // Simpler for testing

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
                false, false, List.of("PERSIST"), null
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

    private Map<String, String> readAllFiles(Path projectRoot) throws Exception {
        Map<String, String> files = new HashMap<>();
        Files.walk(projectRoot)
                .filter(Files::isRegularFile)
                .forEach(path -> {
                    try {
                        String relativePath = projectRoot.relativize(path).toString().replace('\\', '/');
                        String content = Files.readString(path, StandardCharsets.UTF_8);
                        files.put(relativePath, content);
                    } catch (Exception e) {
                        throw new RuntimeException(e);
                    }
                });
        return files;
    }

    private void writeFiles(Path projectRoot, Map<String, String> files) throws Exception {
        for (Map.Entry<String, String> entry : files.entrySet()) {
            Path filePath = projectRoot.resolve(entry.getKey());
            Files.createDirectories(filePath.getParent());
            Files.writeString(filePath, entry.getValue(), StandardCharsets.UTF_8);
        }
    }
}
