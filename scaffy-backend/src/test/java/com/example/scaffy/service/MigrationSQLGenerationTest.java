package com.example.scaffy.service;

import com.example.scaffy.model.AttributeDto;
import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.EntityDto;
import com.example.scaffy.model.RelationshipDto;
import com.example.scaffy.service.migration.MigrationGenerator;
import com.example.scaffy.service.migration.SchemaDiff;
import com.example.scaffy.service.migration.SchemaDiffService;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

/**
 * Test that generates actual SQL output for inspection and manual validation.
 * This demonstrates the PostgreSQL-compatible SQL that would be generated.
 */
public class MigrationSQLGenerationTest {

    private final SchemaDiffService diffService = new SchemaDiffService();
    private final MigrationGenerator migrationGenerator = new MigrationGenerator();

    @Test
    public void testGenerateAddColumnMigration() {
        DiagramDto oldDiagram = buildSimpleDiagram();
        DiagramDto newDiagram = buildDiagramWithAddedColumn();
        
        SchemaDiff diff = diffService.computeDiff(oldDiagram, newDiagram);
        String sql = migrationGenerator.generateMigration(diff, 2, "add_description");
        
        System.out.println("\n=== ADD COLUMN MIGRATION ===");
        System.out.println(sql);
        
        // Verify SQL contains expected PostgreSQL statements
        assertTrue(sql.contains("ALTER TABLE product ADD COLUMN description VARCHAR(255)"));
        assertTrue(sql.contains("Target dialect: PostgreSQL"));
        assertTrue(sql.contains("V2__add_description.sql"));
    }

    @Test
    public void testGenerateDestructiveMigration() {
        DiagramDto oldDiagram = buildSimpleDiagram();
        DiagramDto newDiagram = buildDiagramWithDroppedColumn();
        
        SchemaDiff diff = diffService.computeDiff(oldDiagram, newDiagram);
        assertTrue(diff.hasDestructiveChanges(), "Should detect destructive changes");
        
        String sql = migrationGenerator.generateMigration(diff, 2, "drop_price");
        
        System.out.println("\n=== DESTRUCTIVE MIGRATION (DROP COLUMN) ===");
        System.out.println(sql);
        
        // Verify destructive operations are commented out
        assertTrue(sql.contains("-- ALTER TABLE product DROP COLUMN"), 
                "DROP statements should be commented out");
        assertTrue(sql.contains("WARNING"), "Should warn about data loss");
        assertTrue(sql.contains("DESTRUCTIVE OPERATIONS"));
    }

    @Test
    public void testGenerateTypeChangeMigration() {
        DiagramDto oldDiagram = buildSimpleDiagram();
        DiagramDto newDiagram = buildDiagramWithChangedType();
        
        SchemaDiff diff = diffService.computeDiff(oldDiagram, newDiagram);
        String sql = migrationGenerator.generateMigration(diff, 2, "change_price_type");
        
        System.out.println("\n=== TYPE CHANGE MIGRATION ===");
        System.out.println(sql);
        
        // Verify PostgreSQL-specific type casting
        assertTrue(sql.contains("ALTER COLUMN price TYPE DOUBLE"), 
                "Should change column type");
        assertTrue(sql.contains("USING price::DOUBLE"), 
                "Should use PostgreSQL USING clause for type conversion");
    }

    @Test
    public void testGenerateForeignKeyMigration() {
        DiagramDto oldDiagram = buildDiagramWithoutRelationships();
        DiagramDto newDiagram = buildDiagramWithForeignKey();
        
        SchemaDiff diff = diffService.computeDiff(oldDiagram, newDiagram);
        String sql = migrationGenerator.generateMigration(diff, 2, "add_fk");
        
        System.out.println("\n=== FOREIGN KEY MIGRATION ===");
        System.out.println(sql);
        
        // Verify FK syntax
        assertTrue(sql.contains("ADD CONSTRAINT"), "Should add FK constraint");
        assertTrue(sql.contains("FOREIGN KEY"), "Should use FOREIGN KEY syntax");
        assertTrue(sql.contains("REFERENCES"), "Should reference parent table");
    }

    @Test
    public void testGenerateComplexMigration() {
        DiagramDto oldDiagram = buildSimpleDiagram();
        DiagramDto newDiagram = buildComplexEvolvedDiagram();
        
        SchemaDiff diff = diffService.computeDiff(oldDiagram, newDiagram);
        String sql = migrationGenerator.generateMigration(diff, 2, "complex_evolution");
        
        System.out.println("\n=== COMPLEX MIGRATION (Multiple Changes) ===");
        System.out.println(sql);
        
        // Should have multiple types of changes
        assertTrue(diff.hasChanges());
        assertFalse(diff.getAddedColumns().isEmpty());
        // Note: sku column is added with UNIQUE, so it appears in both addedColumns and the SQL adds constraint inline
        
        // SQL should be well-organized
        assertTrue(sql.contains("Add New Columns"));
    }

    // Helper methods to build test diagrams

    private DiagramDto buildSimpleDiagram() {
        List<AttributeDto> attrs = List.of(
                new AttributeDto("id", "Long", null, true, false, false, null),
                new AttributeDto("name", "String", null, false, false, false, null),
                new AttributeDto("price", "BigDecimal", null, false, false, false, null)
        );
        EntityDto product = new EntityDto("Product", null, new ArrayList<>(attrs));
        return new DiagramDto("test", "com.example", new ArrayList<>(List.of(product)), new ArrayList<>());
    }

    private DiagramDto buildDiagramWithAddedColumn() {
        List<AttributeDto> attrs = List.of(
                new AttributeDto("id", "Long", null, true, false, false, null),
                new AttributeDto("name", "String", null, false, false, false, null),
                new AttributeDto("price", "BigDecimal", null, false, false, false, null),
                new AttributeDto("description", "String", null, false, true, false, null)
        );
        EntityDto product = new EntityDto("Product", null, new ArrayList<>(attrs));
        return new DiagramDto("test", "com.example", new ArrayList<>(List.of(product)), new ArrayList<>());
    }

    private DiagramDto buildDiagramWithDroppedColumn() {
        List<AttributeDto> attrs = List.of(
                new AttributeDto("id", "Long", null, true, false, false, null),
                new AttributeDto("name", "String", null, false, false, false, null)
                // price column dropped
        );
        EntityDto product = new EntityDto("Product", null, new ArrayList<>(attrs));
        return new DiagramDto("test", "com.example", new ArrayList<>(List.of(product)), new ArrayList<>());
    }

    private DiagramDto buildDiagramWithChangedType() {
        List<AttributeDto> attrs = List.of(
                new AttributeDto("id", "Long", null, true, false, false, null),
                new AttributeDto("name", "String", null, false, false, false, null),
                new AttributeDto("price", "Double", null, false, false, false, null) // Changed from BigDecimal
        );
        EntityDto product = new EntityDto("Product", null, new ArrayList<>(attrs));
        return new DiagramDto("test", "com.example", new ArrayList<>(List.of(product)), new ArrayList<>());
    }

    private DiagramDto buildDiagramWithoutRelationships() {
        List<EntityDto> entities = List.of(
                new EntityDto("Product", null, List.of(
                        new AttributeDto("id", "Long", null, true, false, false, null),
                        new AttributeDto("name", "String", null, false, false, false, null)
                )),
                new EntityDto("Category", null, List.of(
                        new AttributeDto("id", "Long", null, true, false, false, null),
                        new AttributeDto("name", "String", null, false, false, false, null)
                ))
        );
        return new DiagramDto("test", "com.example", new ArrayList<>(entities), new ArrayList<>());
    }

    private DiagramDto buildDiagramWithForeignKey() {
        List<EntityDto> entities = List.of(
                new EntityDto("Product", null, List.of(
                        new AttributeDto("id", "Long", null, true, false, false, null),
                        new AttributeDto("name", "String", null, false, false, false, null)
                )),
                new EntityDto("Category", null, List.of(
                        new AttributeDto("id", "Long", null, true, false, false, null),
                        new AttributeDto("name", "String", null, false, false, false, null)
                ))
        );
        List<RelationshipDto> relationships = List.of(
                new RelationshipDto("Product", "Category", "MANY_TO_ONE", "category", "products",
                        true, true, null, null)
        );
        return new DiagramDto("test", "com.example", entities, relationships);
    }

    private DiagramDto buildComplexEvolvedDiagram() {
        List<AttributeDto> attrs = List.of(
                new AttributeDto("id", "Long", null, true, false, false, null),
                new AttributeDto("name", "String", null, false, false, false, null),
                new AttributeDto("price", "BigDecimal", null, false, false, false, null),
                new AttributeDto("sku", "String", null, false, false, true, null), // Added with UNIQUE
                new AttributeDto("description", "String", null, false, true, false, null) // Added nullable
        );
        EntityDto product = new EntityDto("Product", null, new ArrayList<>(attrs));
        return new DiagramDto("test", "com.example", new ArrayList<>(List.of(product)), new ArrayList<>());
    }
}
