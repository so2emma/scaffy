package com.example.scaffy.service;

import com.example.scaffy.model.AttributeDto;
import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.EntityDto;
import com.example.scaffy.model.RelationshipDto;
import com.example.scaffy.service.migration.SchemaDiff;
import com.example.scaffy.service.migration.SchemaDiffService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

/**
 * Unit tests for SchemaDiffService covering all change types.
 */
public class SchemaDiffServiceTest {

    private SchemaDiffService diffService;

    @BeforeEach
    public void setUp() {
        diffService = new SchemaDiffService();
    }

    @Test
    public void testNoChanges() {
        DiagramDto diagram1 = buildSimpleDiagram();
        DiagramDto diagram2 = buildSimpleDiagram();

        SchemaDiff diff = diffService.computeDiff(diagram1, diagram2);

        assertFalse(diff.hasChanges());
        assertFalse(diff.hasDestructiveChanges());
        assertTrue(diff.getAddedTables().isEmpty());
        assertTrue(diff.getDroppedTables().isEmpty());
    }

    @Test
    public void testAddedTable() {
        DiagramDto oldDiagram = buildSimpleDiagram();
        DiagramDto newDiagram = buildSimpleDiagram();

        // Add a new entity
        EntityDto newEntity = new EntityDto("Category", null, List.of(
                new AttributeDto("id", "Long", null, true, false, false, null),
                new AttributeDto("name", "String", null, false, false, false, null)
        ));
        newDiagram.getEntities().add(newEntity);

        SchemaDiff diff = diffService.computeDiff(oldDiagram, newDiagram);

        assertTrue(diff.hasChanges());
        assertFalse(diff.hasDestructiveChanges());
        assertEquals(1, diff.getAddedTables().size());
        assertEquals("category", diff.getAddedTables().get(0).getTableName());
        assertEquals("Category", diff.getAddedTables().get(0).getEntityName());
    }

    @Test
    public void testDroppedTable() {
        DiagramDto oldDiagram = buildSimpleDiagram();
        DiagramDto newDiagram = new DiagramDto("test", "com.example", new ArrayList<>(), new ArrayList<>());

        SchemaDiff diff = diffService.computeDiff(oldDiagram, newDiagram);

        assertTrue(diff.hasChanges());
        assertTrue(diff.hasDestructiveChanges()); // Dropping tables is destructive
        assertEquals(1, diff.getDroppedTables().size());
        assertEquals("product", diff.getDroppedTables().get(0).getTableName());
    }

    @Test
    public void testAddedColumn() {
        DiagramDto oldDiagram = buildSimpleDiagram();
        DiagramDto newDiagram = buildSimpleDiagram();

        // Add a new column to Product
        newDiagram.getEntities().get(0).getAttributes().add(
                new AttributeDto("description", "String", null, false, true, false, null)
        );

        SchemaDiff diff = diffService.computeDiff(oldDiagram, newDiagram);

        assertTrue(diff.hasChanges());
        assertFalse(diff.hasDestructiveChanges());
        assertEquals(1, diff.getAddedColumns().size());

        SchemaDiff.ColumnChange change = diff.getAddedColumns().get(0);
        assertEquals("product", change.getTableName());
        assertEquals("description", change.getColumnName());
        assertEquals("VARCHAR(255)", change.getNewType());
        assertTrue(change.getNewNullable());
    }

    @Test
    public void testAddedColumnNotNull() {
        DiagramDto oldDiagram = buildSimpleDiagram();
        DiagramDto newDiagram = buildSimpleDiagram();

        // Add a NOT NULL column
        newDiagram.getEntities().get(0).getAttributes().add(
                new AttributeDto("sku", "String", null, false, false, false, "DEFAULT-SKU")
        );

        SchemaDiff diff = diffService.computeDiff(oldDiagram, newDiagram);

        assertTrue(diff.hasChanges());
        assertEquals(1, diff.getAddedColumns().size());

        SchemaDiff.ColumnChange change = diff.getAddedColumns().get(0);
        assertEquals("sku", change.getColumnName());
        assertFalse(change.getNewNullable());
        assertEquals("DEFAULT-SKU", change.getDefaultValue());
    }

    @Test
    public void testDroppedColumn() {
        DiagramDto oldDiagram = buildSimpleDiagram();
        DiagramDto newDiagram = buildSimpleDiagram();

        // Remove the 'price' column
        newDiagram.getEntities().get(0).getAttributes().removeIf(attr -> "price".equals(attr.getName()));

        SchemaDiff diff = diffService.computeDiff(oldDiagram, newDiagram);

        assertTrue(diff.hasChanges());
        assertTrue(diff.hasDestructiveChanges()); // Dropping columns is destructive
        assertEquals(1, diff.getDroppedColumns().size());

        SchemaDiff.ColumnChange change = diff.getDroppedColumns().get(0);
        assertEquals("product", change.getTableName());
        assertEquals("price", change.getColumnName());
        assertEquals("DECIMAL(19, 2)", change.getOldType());
    }

    @Test
    public void testChangedColumnType() {
        DiagramDto oldDiagram = buildSimpleDiagram();
        DiagramDto newDiagram = buildSimpleDiagram();

        // Change price from BigDecimal to Double
        AttributeDto priceAttr = newDiagram.getEntities().get(0).getAttributes().stream()
                .filter(attr -> "price".equals(attr.getName()))
                .findFirst()
                .orElseThrow();
        priceAttr.setType("Double");

        SchemaDiff diff = diffService.computeDiff(oldDiagram, newDiagram);

        assertTrue(diff.hasChanges());
        assertEquals(1, diff.getModifiedColumns().size());

        SchemaDiff.ColumnChange change = diff.getModifiedColumns().get(0);
        assertEquals("product", change.getTableName());
        assertEquals("price", change.getColumnName());
        assertEquals("DECIMAL(19, 2)", change.getOldType());
        assertEquals("DOUBLE", change.getNewType());
    }

    @Test
    public void testChangedNullability() {
        DiagramDto oldDiagram = buildSimpleDiagram();
        DiagramDto newDiagram = buildSimpleDiagram();

        // Make 'name' nullable
        AttributeDto nameAttr = newDiagram.getEntities().get(0).getAttributes().stream()
                .filter(attr -> "name".equals(attr.getName()))
                .findFirst()
                .orElseThrow();
        nameAttr.setNullable(true);

        SchemaDiff diff = diffService.computeDiff(oldDiagram, newDiagram);

        assertTrue(diff.hasChanges());
        assertEquals(1, diff.getModifiedColumns().size());

        SchemaDiff.ColumnChange change = diff.getModifiedColumns().get(0);
        assertEquals("product", change.getTableName());
        assertEquals("name", change.getColumnName());
        assertFalse(change.getOldNullable());
        assertTrue(change.getNewNullable());
    }

    @Test
    public void testAddedUniqueConstraint() {
        DiagramDto oldDiagram = buildSimpleDiagram();
        DiagramDto newDiagram = buildSimpleDiagram();

        // Add unique constraint to 'name'
        AttributeDto nameAttr = newDiagram.getEntities().get(0).getAttributes().stream()
                .filter(attr -> "name".equals(attr.getName()))
                .findFirst()
                .orElseThrow();
        nameAttr.setUnique(true);

        SchemaDiff diff = diffService.computeDiff(oldDiagram, newDiagram);

        assertTrue(diff.hasChanges());
        assertEquals(1, diff.getAddedConstraints().size());

        SchemaDiff.ConstraintChange constraint = diff.getAddedConstraints().get(0);
        assertEquals("product", constraint.getTableName());
        assertEquals("name", constraint.getColumnName());
        assertEquals(SchemaDiff.ConstraintType.UNIQUE, constraint.getType());
        assertTrue(constraint.isAdding());
    }

    @Test
    public void testRemovedUniqueConstraint() {
        DiagramDto oldDiagram = buildSimpleDiagram();
        // Make name unique in old diagram
        oldDiagram.getEntities().get(0).getAttributes().stream()
                .filter(attr -> "name".equals(attr.getName()))
                .findFirst()
                .orElseThrow()
                .setUnique(true);

        DiagramDto newDiagram = buildSimpleDiagram();
        // name is not unique in new diagram

        SchemaDiff diff = diffService.computeDiff(oldDiagram, newDiagram);

        assertTrue(diff.hasChanges());
        assertEquals(1, diff.getDroppedConstraints().size());

        SchemaDiff.ConstraintChange constraint = diff.getDroppedConstraints().get(0);
        assertEquals("product", constraint.getTableName());
        assertEquals("name", constraint.getColumnName());
        assertEquals(SchemaDiff.ConstraintType.UNIQUE, constraint.getType());
        assertFalse(constraint.isAdding());
    }

    @Test
    public void testAddedForeignKey() {
        DiagramDto oldDiagram = buildSimpleDiagram();
        DiagramDto newDiagram = buildDiagramWithRelationships();

        SchemaDiff diff = diffService.computeDiff(oldDiagram, newDiagram);

        assertTrue(diff.hasChanges());
        assertFalse(diff.getAddedForeignKeys().isEmpty());

        // Should have FK from Product to Category (MANY_TO_ONE)
        boolean foundFK = diff.getAddedForeignKeys().stream()
                .anyMatch(fk -> "product".equals(fk.getTableName()) && 
                               "category".equals(fk.getReferencedTable()));
        assertTrue(foundFK, "Should have FK from product to category");
    }

    @Test
    public void testDroppedForeignKey() {
        DiagramDto oldDiagram = buildDiagramWithRelationships();
        DiagramDto newDiagram = buildSimpleDiagram();

        SchemaDiff diff = diffService.computeDiff(oldDiagram, newDiagram);

        assertTrue(diff.hasChanges());
        assertFalse(diff.getDroppedForeignKeys().isEmpty());

        boolean foundFK = diff.getDroppedForeignKeys().stream()
                .anyMatch(fk -> "product".equals(fk.getTableName()));
        assertTrue(foundFK, "Should have dropped FK from product");
    }

    @Test
    public void testManyToManyForeignKeys() {
        DiagramDto oldDiagram = buildSimpleDiagram();
        DiagramDto newDiagram = buildDiagramWithManyToMany();

        SchemaDiff diff = diffService.computeDiff(oldDiagram, newDiagram);

        assertTrue(diff.hasChanges());
        assertEquals(2, diff.getAddedForeignKeys().size());

        // Should have two FKs in the join table
        boolean hasProductFK = diff.getAddedForeignKeys().stream()
                .anyMatch(fk -> fk.getTableName().contains("product") && 
                               fk.getReferencedTable().equals("product"));
        boolean hasTagFK = diff.getAddedForeignKeys().stream()
                .anyMatch(fk -> fk.getTableName().contains("tag") && 
                               fk.getReferencedTable().equals("tag"));

        assertTrue(hasProductFK, "Should have FK to product");
        assertTrue(hasTagFK, "Should have FK to tag");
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

    private DiagramDto buildDiagramWithRelationships() {
        List<EntityDto> entities = new ArrayList<>();

        // Product entity
        entities.add(new EntityDto("Product", null, new ArrayList<>(List.of(
                new AttributeDto("id", "Long", null, true, false, false, null),
                new AttributeDto("name", "String", null, false, false, false, null),
                new AttributeDto("price", "BigDecimal", null, false, false, false, null)
        ))));

        // Category entity
        entities.add(new EntityDto("Category", null, List.of(
                new AttributeDto("id", "Long", null, true, false, false, null),
                new AttributeDto("name", "String", null, false, false, false, null)
        )));

        // MANY_TO_ONE relationship: Product -> Category
        List<RelationshipDto> relationships = List.of(
                new RelationshipDto("Product", "Category", "MANY_TO_ONE", "category", "products", 
                        true, true, null, null)
        );

        return new DiagramDto("test", "com.example", entities, new ArrayList<>(relationships));
    }

    private DiagramDto buildDiagramWithManyToMany() {
        List<EntityDto> entities = new ArrayList<>();

        // Product entity
        entities.add(new EntityDto("Product", null, new ArrayList<>(List.of(
                new AttributeDto("id", "Long", null, true, false, false, null),
                new AttributeDto("name", "String", null, false, false, false, null),
                new AttributeDto("price", "BigDecimal", null, false, false, false, null)
        ))));

        // Tag entity
        entities.add(new EntityDto("Tag", null, List.of(
                new AttributeDto("id", "Long", null, true, false, false, null),
                new AttributeDto("name", "String", null, false, false, false, null)
        )));

        // MANY_TO_MANY relationship
        List<RelationshipDto> relationships = List.of(
                new RelationshipDto("Product", "Tag", "MANY_TO_MANY", "tags", "products", 
                        true, true, null, "product_tags")
        );

        return new DiagramDto("test", "com.example", entities, new ArrayList<>(relationships));
    }
}
