package com.example.scaffy.service;

import com.example.scaffy.model.AttributeDto;
import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.EntityDto;
import com.example.scaffy.model.RelationshipDto;
import java.util.Arrays;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;

import static org.junit.jupiter.api.Assertions.*;

@SpringBootTest
public class ReverseEngineeringServiceTest {

    @Autowired
    private ReverseEngineeringService reverseEngineeringService;

    @Autowired
    private ValidationService validationService;

    @Test
    public void testParseDdlSuccess() {
        String ddl = """
            -- Author table
            CREATE TABLE authors (
                id BIGINT PRIMARY KEY AUTO_INCREMENT,
                name VARCHAR(100) NOT NULL UNIQUE
            );
            
            -- Category table
            CREATE TABLE categories (
                id BIGINT PRIMARY KEY AUTO_INCREMENT,
                name VARCHAR(50) NOT NULL,
                status ENUM('ACTIVE', 'INACTIVE', 'ARCHIVED') DEFAULT 'ACTIVE'
            );
            
            /* Book table */
            CREATE TABLE books (
                id BIGINT PRIMARY KEY,
                title VARCHAR(255) NOT NULL,
                author_id BIGINT,
                deleted_at TIMESTAMP,
                FOREIGN KEY (author_id) REFERENCES authors(id)
            );
            
            -- Many to Many Join Table
            CREATE TABLE book_categories (
                book_id BIGINT NOT NULL,
                category_id BIGINT NOT NULL,
                PRIMARY KEY (book_id, category_id),
                FOREIGN KEY (book_id) REFERENCES books(id),
                FOREIGN KEY (category_id) REFERENCES categories(id)
            );
            """;

        DiagramDto diagram = reverseEngineeringService.parseDdl(ddl);

        assertNotNull(diagram);
        // Authors, Categories and Books entities are present; book_categories is converted to a Many-to-Many relationship
        assertEquals(3, diagram.getEntities().size());
        
        EntityDto authorEntity = diagram.getEntities().stream()
                .filter(e -> e.getName().equals("Authors"))
                .findFirst()
                .orElse(null);
        assertNotNull(authorEntity);
        assertEquals("authors", authorEntity.getTableName());
        assertFalse(authorEntity.isSoftDelete());
        
        EntityDto bookEntity = diagram.getEntities().stream()
                .filter(e -> e.getName().equals("Books"))
                .findFirst()
                .orElse(null);
        assertNotNull(bookEntity);
        assertTrue(bookEntity.isSoftDelete()); // deleted_at marks it soft delete
        
        AttributeDto titleAttr = bookEntity.getAttributes().stream()
                .filter(a -> a.getName().equals("title"))
                .findFirst()
                .orElse(null);
        assertNotNull(titleAttr);
        assertEquals("String", titleAttr.getType());
        assertFalse(titleAttr.isNullable());
        assertNotNull(titleAttr.getValidation());
        assertTrue(titleAttr.getValidation().isRequired());
        assertEquals(255, titleAttr.getValidation().getMaxSize());

        // Assert SQL enum mapping
        EntityDto categoryEntity = diagram.getEntities().stream()
                .filter(e -> e.getName().equals("Categories"))
                .findFirst()
                .orElse(null);
        assertNotNull(categoryEntity);
        AttributeDto statusAttr = categoryEntity.getAttributes().stream()
                .filter(a -> a.getName().equals("status"))
                .findFirst()
                .orElse(null);
        assertNotNull(statusAttr);
        assertEquals("Enum", statusAttr.getType());
        assertEquals(Arrays.asList("ACTIVE", "INACTIVE", "ARCHIVED"), statusAttr.getEnumValues());

        // Relationships: Many-to-One and Many-to-Many
        assertEquals(2, diagram.getRelationships().size());

        RelationshipPool: {
            RelationshipDto manyToOne = diagram.getRelationships().stream()
                    .filter(r -> r.getType().equals("MANY_TO_ONE"))
                    .findFirst()
                    .orElse(null);
            assertNotNull(manyToOne);
            assertEquals("Books", manyToOne.getFrom());
            assertEquals("Authors", manyToOne.getTo());
            assertEquals("author", manyToOne.getFromField());
            assertEquals("books", manyToOne.getToField());

            RelationshipDto manyToMany = diagram.getRelationships().stream()
                    .filter(r -> r.getType().equals("MANY_TO_MANY"))
                    .findFirst()
                    .orElse(null);
            assertNotNull(manyToMany);
            assertEquals("Books", manyToMany.getFrom());
            assertEquals("Categories", manyToMany.getTo());
            assertEquals("categories", manyToMany.getFromField());
            assertEquals("books", manyToMany.getToField());
            assertEquals("book_categories", manyToMany.getJoinTable());
        }
    }

    @Test
    public void testScanSpringBootProjectSuccess() throws java.io.IOException {
        java.nio.file.Path tempDir = java.nio.file.Files.createTempDirectory("scaffy-test-project");
        java.nio.file.Path packageDir = tempDir.resolve("src/main/java/com/example/entity");
        java.nio.file.Files.createDirectories(packageDir);

        String javaClass = """
            package com.example.entity;
            
            import jakarta.persistence.*;
            import java.time.Instant;
            import java.math.BigDecimal;
            
            @Entity
            @Table(name = "items")
            public class Item {
                @Id
                @GeneratedValue(strategy = GenerationType.IDENTITY)
                private Long id;
                
                @Column(name = "name", nullable = false)
                private String name;
                
                @Column(name = "price")
                private BigDecimal price = BigDecimal.ZERO;
                
                @Column(name = "created_at", nullable = false, updatable = false)
                private java.time.Instant createdAt = java.time.Instant.now();
                
                @Enumerated(EnumType.STRING)
                private ItemStatus status;

                @ManyToOne
                @JoinColumn(name = "order_id")
                private Order order;
            }
            """;

        String orderClass = """
            package com.example.entity;
            
            import jakarta.persistence.*;
            import java.util.List;
            
            @Entity
            @Table(name = "orders")
            public class Order {
                @Id
                private Long id;
                
                @OneToMany(mappedBy = "order")
                private List<Item> items;
            }
            """;

        String statusEnumClass = """
            package com.example.entity;
            
            public enum ItemStatus {
                DRAFT,
                PUBLISHED,
                ARCHIVED
            }
            """;

        java.nio.file.Files.writeString(packageDir.resolve("Item.java"), javaClass);
        java.nio.file.Files.writeString(packageDir.resolve("Order.java"), orderClass);
        java.nio.file.Files.writeString(packageDir.resolve("ItemStatus.java"), statusEnumClass);

        DiagramDto diagram = reverseEngineeringService.scanSpringBootProject(tempDir.toString());

        assertNotNull(diagram);
        assertEquals("com.example", diagram.getBasePackage());
        assertEquals(2, diagram.getEntities().size());

        EntityDto itemEntity = diagram.getEntities().stream()
                .filter(e -> e.getName().equals("Item"))
                .findFirst()
                .orElse(null);
        assertNotNull(itemEntity);
        assertEquals("items", itemEntity.getTableName());

        // Validate attribute parsing with default assignments and LocalDateTime mapping
        AttributeDto priceAttr = itemEntity.getAttributes().stream()
                .filter(a -> a.getName().equals("price"))
                .findFirst()
                .orElse(null);
        assertNotNull(priceAttr);
        assertEquals("BigDecimal", priceAttr.getType());

        AttributeDto createdAtAttr = itemEntity.getAttributes().stream()
                .filter(a -> a.getName().equals("createdAt"))
                .findFirst()
                .orElse(null);
        assertNotNull(createdAtAttr);
        assertEquals("LocalDateTime", createdAtAttr.getType()); // Instant mapped to LocalDateTime
        assertFalse(createdAtAttr.isNullable());

        // Validate status enum mapping
        AttributeDto statusAttr = itemEntity.getAttributes().stream()
                .filter(a -> a.getName().equals("status"))
                .findFirst()
                .orElse(null);
        assertNotNull(statusAttr);
        assertEquals("Enum", statusAttr.getType());
        assertEquals(Arrays.asList("DRAFT", "PUBLISHED", "ARCHIVED"), statusAttr.getEnumValues());

        // Validate mapped relationship
        assertEquals(1, diagram.getRelationships().size());
        RelationshipDto rel = diagram.getRelationships().get(0);
        assertEquals("Item", rel.getFrom());
        assertEquals("Order", rel.getTo());
        assertEquals("MANY_TO_ONE", rel.getType());
        assertEquals("order", rel.getFromField());
        assertEquals("items", rel.getToField()); // bidirectionally linked via mappedBy

        // Clean up
        deleteDirectory(tempDir.toFile());
    }

    @Test
    public void testParseDdlInlineReferencesConstraintsAndPostgresTypes() {
        String ddl = """
            CREATE TABLE "public"."users" (
                id BIGSERIAL PRIMARY KEY,
                email VARCHAR(120) NOT NULL,
                is_active BOOL NOT NULL DEFAULT TRUE,
                CONSTRAINT uq_users_email UNIQUE (email)
            );

            CREATE  TABLE
            IF NOT EXISTS public.orders (
                id SERIAL PRIMARY KEY,
                total NUMERIC(10, 2) NOT NULL,
                user_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
                status VARCHAR(32),
                CONSTRAINT chk_orders_total CHECK (total >= 0),
                INDEX idx_orders_status (status)
            ) PARTITION BY RANGE (id); -- trailing comment without newline""";

        DiagramDto diagram = reverseEngineeringService.parseDdl(ddl);

        assertNotNull(diagram);
        assertEquals(2, diagram.getEntities().size());

        EntityDto users = diagram.getEntities().stream()
                .filter(e -> e.getName().equals("Users"))
                .findFirst()
                .orElse(null);
        assertNotNull(users);
        assertEquals("users", users.getTableName());
        assertEquals(3, users.getAttributes().size());
        assertEquals("Long", users.getAttributes().get(0).getType());
        assertTrue(users.getAttributes().get(0).isPrimaryKey());
        assertEquals("Boolean", users.getAttributes().get(2).getType());

        EntityDto orders = diagram.getEntities().stream()
                .filter(e -> e.getName().equals("Orders"))
                .findFirst()
                .orElse(null);
        assertNotNull(orders);
        assertEquals("orders", orders.getTableName());
        assertEquals(3, orders.getAttributes().size());
        assertEquals("Integer", orders.getAttributes().get(0).getType());
        assertEquals("BigDecimal", orders.getAttributes().get(1).getType());

        assertEquals(1, diagram.getRelationships().size());
        RelationshipDto rel = diagram.getRelationships().get(0);
        assertEquals("Orders", rel.getFrom());
        assertEquals("Users", rel.getTo());
        assertEquals("MANY_TO_ONE", rel.getType());
        assertEquals("user", rel.getFromField());
        assertEquals(Boolean.FALSE, rel.getFromNullable());
    }

    @Test
    public void testParseDdlJoinTableWithInlineReferences() {
        String ddl = """
            CREATE TABLE students (id BIGINT PRIMARY KEY, name VARCHAR(80));
            CREATE TABLE courses (id BIGINT PRIMARY KEY, title VARCHAR(120));
            CREATE TABLE enrollments (
                student_id BIGINT REFERENCES students(id),
                course_id BIGINT REFERENCES courses(id),
                PRIMARY KEY (student_id, course_id)
            );
            """;

        DiagramDto diagram = reverseEngineeringService.parseDdl(ddl);
        assertEquals(2, diagram.getEntities().size());
        assertEquals(1, diagram.getRelationships().size());
        RelationshipDto m2m = diagram.getRelationships().get(0);
        assertEquals("MANY_TO_MANY", m2m.getType());
        assertEquals("enrollments", m2m.getJoinTable());
    }

    @Test
    public void testParseDdlRemovesForeignKeyScalarAttributesAndDisambiguatesMultipleFks() {
        String ddl = """
            CREATE TABLE tenant (
                id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                name VARCHAR(255) NOT NULL,
                created_by UUID,
                modified_by UUID,
                deleted_at TIMESTAMP,
                CONSTRAINT uq_tenant_name UNIQUE (name),
                CONSTRAINT ck_tenant_status CHECK (name <> '')
            );

            CREATE TABLE users (
                id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                email VARCHAR(255) NOT NULL,
                tenant_id UUID REFERENCES tenant (id)
            );

            ALTER TABLE tenant ADD CONSTRAINT fk_tenant_created_by FOREIGN KEY (created_by) REFERENCES users (id);
            ALTER TABLE tenant ADD CONSTRAINT fk_tenant_modified_by FOREIGN KEY (modified_by) REFERENCES users (id);

            CREATE TABLE certification (
                id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                certified_by UUID REFERENCES users (id),
                created_by UUID REFERENCES users (id),
                modified_by UUID REFERENCES users (id)
            );
            """;

        DiagramDto diagram = reverseEngineeringService.parseDdl(ddl);
        var errors = validationService.validate(diagram);
        assertTrue(errors.isEmpty(), "Expected 0 validation errors but got: " + errors);

        EntityDto tenant = diagram.getEntities().stream()
                .filter(e -> e.getName().equals("Tenant"))
                .findFirst()
                .orElseThrow();
        // created_by and modified_by are now relationships to Users, not conflicting scalar attributes
        assertTrue(tenant.getAttributes().stream().noneMatch(a -> a.getName().equalsIgnoreCase("createdBy")));
        assertTrue(tenant.getAttributes().stream().noneMatch(a -> a.getName().equalsIgnoreCase("modifiedBy")));

        long certificationToUsers = diagram.getRelationships().stream()
                .filter(r -> r.getFrom().equals("Certification") && r.getTo().equals("Users"))
                .map(RelationshipDto::getToField)
                .distinct()
                .count();
        assertEquals(3, certificationToUsers);
    }

    private void deleteDirectory(java.io.File file) {
        if (file.isDirectory()) {
            for (java.io.File sub : file.listFiles()) {
                deleteDirectory(sub);
            }
        }
        file.delete();
    }
}
