package com.example.scaffy.service;

import com.example.scaffy.model.AttributeDto;
import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.EntityDto;
import com.example.scaffy.model.RelationshipDto;
import com.example.scaffy.service.migration.MigrationGenerator;
import com.example.scaffy.service.migration.SchemaDiff;
import com.example.scaffy.service.migration.SchemaDiffService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

/**
 * Integration test that validates generated migration SQL against a live PostgreSQL database.
 * Tests use a throwaway schema to avoid affecting the public schema.
 */
public class PostgresMigrationIntegrationTest {

    // Connection details default to the local docker-compose database (which maps 5435 -> 5432)
    // and can be overridden so the test works against any Postgres.
    private static final String POSTGRES_URL =
            System.getenv().getOrDefault("SCAFFY_TEST_DB_URL", "jdbc:postgresql://localhost:5435/scaffy_db");
    private static final String POSTGRES_USER =
            System.getenv().getOrDefault("SCAFFY_TEST_DB_USER", "scaffy");
    private static final String POSTGRES_PASSWORD =
            System.getenv().getOrDefault("SCAFFY_TEST_DB_PASSWORD", "scaffy_secret");

    /** Skips these tests instead of failing them when no Postgres is reachable. */
    @BeforeAll
    public static void requirePostgres() {
        try (Connection probe = DriverManager.getConnection(POSTGRES_URL, POSTGRES_USER, POSTGRES_PASSWORD)) {
            assumeTrue(probe.isValid(5), "Postgres reachable but connection invalid");
        } catch (Exception e) {
            assumeTrue(false, "Postgres not reachable at " + POSTGRES_URL + " (" + e.getMessage() + ")");
        }
    }

    private SchemaDiffService diffService;
    private MigrationGenerator migrationGenerator;
    private String testSchema;

    @BeforeEach
    public void setUp() {
        diffService = new SchemaDiffService();
        migrationGenerator = new MigrationGenerator();
        testSchema = "diff_test_" + UUID.randomUUID().toString().replace("-", "");
    }

    @AfterEach
    public void tearDown() {
        // Clean up the test schema
        try (Connection conn = DriverManager.getConnection(POSTGRES_URL, POSTGRES_USER, POSTGRES_PASSWORD);
             Statement stmt = conn.createStatement()) {
            stmt.execute("DROP SCHEMA IF EXISTS " + testSchema + " CASCADE");
        } catch (Exception e) {
            System.err.println("Failed to clean up test schema: " + e.getMessage());
        }
    }

    @Test
    public void testGeneratedBaselineIsValidPostgres() throws Exception {
        // Create a simple baseline schema
        DiagramDto baseline = buildBaselineDiagram();
        
        try (Connection conn = DriverManager.getConnection(POSTGRES_URL, POSTGRES_USER, POSTGRES_PASSWORD);
             Statement stmt = conn.createStatement()) {
            
            // Create test schema
            stmt.execute("CREATE SCHEMA " + testSchema);
            stmt.execute("SET search_path TO " + testSchema);
            
            // Generate and execute baseline SQL (simulating V1__init.sql)
            String baselineSQL = generateBaselineSQL(baseline);
            System.out.println("Executing baseline SQL in schema: " + testSchema);
            
            for (String sqlStatement : baselineSQL.split(";")) {
                String trimmed = sqlStatement.trim();
                if (!trimmed.isEmpty() && !trimmed.startsWith("--")) {
                    stmt.execute(trimmed);
                }
            }
            
            // Verify tables were created
            var rs = stmt.executeQuery("SELECT table_name FROM information_schema.tables " +
                    "WHERE table_schema = '" + testSchema + "'");
            
            List<String> tables = new ArrayList<>();
            while (rs.next()) {
                tables.add(rs.getString(1));
            }
            
            assertTrue(tables.contains("product"), "product table should exist");
            assertTrue(tables.contains("category"), "category table should exist");
            
            System.out.println("✓ Baseline SQL executed successfully");
        }
    }

    @Test
    public void testGeneratedMigrationIsValidPostgres() throws Exception {
        DiagramDto oldDiagram = buildBaselineDiagram();
        DiagramDto newDiagram = buildEvolvedDiagram();
        
        try (Connection conn = DriverManager.getConnection(POSTGRES_URL, POSTGRES_USER, POSTGRES_PASSWORD);
             Statement stmt = conn.createStatement()) {
            
            // Create test schema and baseline
            stmt.execute("CREATE SCHEMA " + testSchema);
            stmt.execute("SET search_path TO " + testSchema);
            
            String baselineSQL = generateBaselineSQL(oldDiagram);
            for (String sqlStatement : baselineSQL.split(";")) {
                String trimmed = sqlStatement.trim();
                if (!trimmed.isEmpty() && !trimmed.startsWith("--")) {
                    stmt.execute(trimmed);
                }
            }
            
            // Generate diff migration
            SchemaDiff diff = diffService.computeDiff(oldDiagram, newDiagram);
            String migrationSQL = migrationGenerator.generateMigration(diff, 2, "test_evolution");
            
            System.out.println("Generated migration SQL:");
            System.out.println(migrationSQL);
            
            // Execute migration SQL
            for (String sqlStatement : migrationSQL.split(";")) {
                String trimmed = sqlStatement.trim();
                if (trimmed.isEmpty()) {
                    continue;
                }
                
                // Strip comment lines from the statement
                StringBuilder executableSQL = new StringBuilder();
                for (String line : trimmed.split("\n")) {
                    String trimmedLine = line.trim();
                    if (!trimmedLine.startsWith("--") && !trimmedLine.isEmpty()) {
                        executableSQL.append(line).append("\n");
                    }
                }
                
                String finalSQL = executableSQL.toString().trim();
                if (!finalSQL.isEmpty()) {
                    try {
                        stmt.execute(finalSQL);
                    } catch (Exception e) {
                        System.err.println("Failed to execute: " + finalSQL);
                        throw e;
                    }
                }
            }
            
            // Verify the evolved schema
            var rs = stmt.executeQuery("SELECT column_name FROM information_schema.columns " +
                    "WHERE table_schema = '" + testSchema + "' AND table_name = 'product'");
            
            List<String> columns = new ArrayList<>();
            while (rs.next()) {
                columns.add(rs.getString(1));
            }
            
            assertTrue(columns.contains("description"), "New description column should exist");
            assertTrue(columns.contains("sku"), "New sku column should exist");
            
            System.out.println("✓ Migration SQL executed successfully");
            System.out.println("✓ Evolved schema validated");
        }
    }

    @Test
    public void testAddedForeignKeyIsValid() throws Exception {
        // Start with no relationships
        DiagramDto oldDiagram = new DiagramDto("test", "com.example", 
                buildEntitiesWithoutRelationships(), new ArrayList<>());
        
        // Add relationship
        DiagramDto newDiagram = new DiagramDto("test", "com.example",
                buildEntitiesWithoutRelationships(), buildRelationships());
        
        try (Connection conn = DriverManager.getConnection(POSTGRES_URL, POSTGRES_USER, POSTGRES_PASSWORD);
             Statement stmt = conn.createStatement()) {
            
            stmt.execute("CREATE SCHEMA " + testSchema);
            stmt.execute("SET search_path TO " + testSchema);
            
            // Create baseline
            String baselineSQL = generateBaselineSQL(oldDiagram);
            for (String sqlStatement : baselineSQL.split(";")) {
                String trimmed = sqlStatement.trim();
                if (trimmed.isEmpty()) {
                    continue;
                }
                
                // Strip comment lines
                StringBuilder executableSQL = new StringBuilder();
                for (String line : trimmed.split("\n")) {
                    String trimmedLine = line.trim();
                    if (!trimmedLine.startsWith("--") && !trimmedLine.isEmpty()) {
                        executableSQL.append(line).append("\n");
                    }
                }
                
                String finalSQL = executableSQL.toString().trim();
                if (!finalSQL.isEmpty()) {
                    stmt.execute(finalSQL);
                }
            }
            
            // Generate and execute FK migration
            SchemaDiff diff = diffService.computeDiff(oldDiagram, newDiagram);
            String migrationSQL = migrationGenerator.generateMigration(diff, 2, "add_fk");
            
            for (String sqlStatement : migrationSQL.split(";")) {
                String trimmed = sqlStatement.trim();
                if (trimmed.isEmpty()) {
                    continue;
                }
                
                // Strip comment lines from the statement
                StringBuilder executableSQL = new StringBuilder();
                for (String line : trimmed.split("\n")) {
                    String trimmedLine = line.trim();
                    if (!trimmedLine.startsWith("--") && !trimmedLine.isEmpty()) {
                        executableSQL.append(line).append("\n");
                    }
                }
                
                String finalSQL = executableSQL.toString().trim();
                if (!finalSQL.isEmpty()) {
                    stmt.execute(finalSQL);
                }
            }
            
            // Verify FK was created
            var rs = stmt.executeQuery("SELECT constraint_name FROM information_schema.table_constraints " +
                    "WHERE table_schema = '" + testSchema + "' AND constraint_type = 'FOREIGN KEY'");
            
            assertTrue(rs.next(), "Foreign key constraint should exist");
            
            System.out.println("✓ Foreign key added successfully");
        }
    }

    @Test
    public void testAddedEntityCreatesTable() throws Exception {
        // Start with a simple diagram
        DiagramDto oldDiagram = new DiagramDto("test", "com.example",
                List.of(new EntityDto("Product", null, List.of(
                        new AttributeDto("id", "Long", null, true, false, false, null),
                        new AttributeDto("name", "String", null, false, false, false, null)
                ))), new ArrayList<>());
        
        // Add a new entity (Supplier) with multiple columns
        DiagramDto newDiagram = new DiagramDto("test", "com.example",
                List.of(
                    new EntityDto("Product", null, List.of(
                            new AttributeDto("id", "Long", null, true, false, false, null),
                            new AttributeDto("name", "String", null, false, false, false, null)
                    )),
                    new EntityDto("Supplier", null, List.of(
                            new AttributeDto("id", "Long", null, true, false, false, null),
                            new AttributeDto("companyName", "String", null, false, false, false, null),
                            new AttributeDto("email", "String", null, false, true, true, null),
                            new AttributeDto("rating", "Integer", null, false, true, false, null)
                    ))
                ), new ArrayList<>());
        
        try (Connection conn = DriverManager.getConnection(POSTGRES_URL, POSTGRES_USER, POSTGRES_PASSWORD);
             Statement stmt = conn.createStatement()) {
            
            stmt.execute("CREATE SCHEMA " + testSchema);
            stmt.execute("SET search_path TO " + testSchema);
            
            // Create baseline with just Product
            String baselineSQL = generateBaselineSQL(oldDiagram);
            for (String sqlStatement : baselineSQL.split(";")) {
                String trimmed = sqlStatement.trim();
                if (trimmed.isEmpty()) {
                    continue;
                }
                
                StringBuilder executableSQL = new StringBuilder();
                for (String line : trimmed.split("\n")) {
                    String trimmedLine = line.trim();
                    if (!trimmedLine.startsWith("--") && !trimmedLine.isEmpty()) {
                        executableSQL.append(line).append("\n");
                    }
                }
                
                String finalSQL = executableSQL.toString().trim();
                if (!finalSQL.isEmpty()) {
                    stmt.execute(finalSQL);
                }
            }
            
            // Generate and execute migration that adds Supplier table
            SchemaDiff diff = diffService.computeDiff(oldDiagram, newDiagram);
            String migrationSQL = migrationGenerator.generateMigration(diff, 2, "add_supplier");
            
            System.out.println("Generated migration for added entity:");
            System.out.println(migrationSQL);
            
            for (String sqlStatement : migrationSQL.split(";")) {
                String trimmed = sqlStatement.trim();
                if (trimmed.isEmpty()) {
                    continue;
                }
                
                StringBuilder executableSQL = new StringBuilder();
                for (String line : trimmed.split("\n")) {
                    String trimmedLine = line.trim();
                    if (!trimmedLine.startsWith("--") && !trimmedLine.isEmpty()) {
                        executableSQL.append(line).append("\n");
                    }
                }
                
                String finalSQL = executableSQL.toString().trim();
                if (!finalSQL.isEmpty()) {
                    try {
                        stmt.execute(finalSQL);
                    } catch (Exception e) {
                        System.err.println("Failed to execute: " + finalSQL);
                        throw e;
                    }
                }
            }
            
            // Verify supplier table was created
            var rsTable = stmt.executeQuery("SELECT table_name FROM information_schema.tables " +
                    "WHERE table_schema = '" + testSchema + "' AND table_name = 'supplier'");
            assertTrue(rsTable.next(), "supplier table should exist");
            
            // Verify columns
            var rsColumns = stmt.executeQuery("SELECT column_name, is_nullable, data_type FROM information_schema.columns " +
                    "WHERE table_schema = '" + testSchema + "' AND table_name = 'supplier' ORDER BY ordinal_position");
            
            List<String> columns = new ArrayList<>();
            while (rsColumns.next()) {
                columns.add(rsColumns.getString(1));
            }
            
            assertTrue(columns.contains("id"), "id column should exist");
            assertTrue(columns.contains("company_name"), "company_name column should exist");
            assertTrue(columns.contains("email"), "email column should exist");
            assertTrue(columns.contains("rating"), "rating column should exist");
            
            // Verify primary key
            var rsPK = stmt.executeQuery("SELECT constraint_type FROM information_schema.table_constraints " +
                    "WHERE table_schema = '" + testSchema + "' AND table_name = 'supplier' AND constraint_type = 'PRIMARY KEY'");
            assertTrue(rsPK.next(), "Primary key constraint should exist");
            
            // Verify unique constraint on email
            var rsUnique = stmt.executeQuery("SELECT constraint_name FROM information_schema.table_constraints " +
                    "WHERE table_schema = '" + testSchema + "' AND table_name = 'supplier' AND constraint_type = 'UNIQUE'");
            assertTrue(rsUnique.next(), "UNIQUE constraint on email should exist");
            
            System.out.println("✓ New entity table created with all columns and constraints");
        }
    }

    // Helper methods

    private DiagramDto buildBaselineDiagram() {
        List<EntityDto> entities = List.of(
                new EntityDto("Product", null, List.of(
                        new AttributeDto("id", "Long", null, true, false, false, null),
                        new AttributeDto("name", "String", null, false, false, false, null),
                        new AttributeDto("price", "BigDecimal", null, false, false, false, null)
                )),
                new EntityDto("Category", null, List.of(
                        new AttributeDto("id", "Long", null, true, false, false, null),
                        new AttributeDto("name", "String", null, false, false, false, null)
                ))
        );
        
        return new DiagramDto("test", "com.example", new ArrayList<>(entities), new ArrayList<>());
    }

    private DiagramDto buildEvolvedDiagram() {
        List<EntityDto> entities = List.of(
                new EntityDto("Product", null, new ArrayList<>(List.of(
                        new AttributeDto("id", "Long", null, true, false, false, null),
                        new AttributeDto("name", "String", null, false, false, false, null),
                        new AttributeDto("price", "BigDecimal", null, false, false, false, null),
                        new AttributeDto("description", "String", null, false, true, false, null),
                        new AttributeDto("sku", "String", null, false, false, false, "SKU-000")
                ))),
                new EntityDto("Category", null, List.of(
                        new AttributeDto("id", "Long", null, true, false, false, null),
                        new AttributeDto("name", "String", null, false, false, false, null)
                ))
        );
        
        return new DiagramDto("test", "com.example", entities, new ArrayList<>());
    }

    private List<EntityDto> buildEntitiesWithoutRelationships() {
        return List.of(
                new EntityDto("Product", null, List.of(
                        new AttributeDto("id", "Long", null, true, false, false, null),
                        new AttributeDto("name", "String", null, false, false, false, null)
                )),
                new EntityDto("Category", null, List.of(
                        new AttributeDto("id", "Long", null, true, false, false, null),
                        new AttributeDto("name", "String", null, false, false, false, null)
                ))
        );
    }

    private List<RelationshipDto> buildRelationships() {
        return List.of(
                new RelationshipDto("Product", "Category", "MANY_TO_ONE", "category", "products",
                        true, true, null, null)
        );
    }

    /**
     * Simplified baseline SQL generator (mimics V1__init.sql.ftl logic).
     */
    private String generateBaselineSQL(DiagramDto diagram) {
        StringBuilder sql = new StringBuilder();
        
        for (EntityDto entity : diagram.getEntities()) {
            String tableName = toSnakeCase(entity.getName());
            sql.append("CREATE TABLE ").append(tableName).append(" (\n");
            
            for (AttributeDto attr : entity.getAttributes()) {
                String colName = toSnakeCase(attr.getName());
                String colType = mapJavaTypeToSQL(attr.getType());
                
                sql.append("  ").append(colName).append(" ").append(colType);
                
                if (!attr.isNullable() || attr.isPrimaryKey()) {
                    sql.append(" NOT NULL");
                }
                
                if (attr.isPrimaryKey()) {
                    sql.append(" PRIMARY KEY");
                }
                
                sql.append(",\n");
            }
            
            // Remove trailing comma
            sql.setLength(sql.length() - 2);
            sql.append("\n);\n\n");
        }
        
        // Add FK constraints from relationships
        if (diagram.getRelationships() != null) {
            for (RelationshipDto rel : diagram.getRelationships()) {
                if ("MANY_TO_ONE".equals(rel.getType())) {
                    String fromTable = toSnakeCase(rel.getFrom());
                    String toTable = toSnakeCase(rel.getTo());
                    String fkColumn = toSnakeCase(rel.getFromField()) + "_id";
                    
                    sql.append("ALTER TABLE ").append(fromTable)
                       .append(" ADD COLUMN ").append(fkColumn).append(" BIGINT;\n");
                    
                    sql.append("ALTER TABLE ").append(fromTable)
                       .append(" ADD CONSTRAINT fk_").append(fromTable).append("_").append(fkColumn)
                       .append(" FOREIGN KEY (").append(fkColumn).append(")")
                       .append(" REFERENCES ").append(toTable).append("(id);\n\n");
                }
            }
        }
        
        return sql.toString();
    }

    private String toSnakeCase(String camelCase) {
        return camelCase.replaceAll("([a-z])([A-Z])", "$1_$2").toLowerCase();
    }

    private String mapJavaTypeToSQL(String javaType) {
        return switch (javaType) {
            case "Long" -> "BIGINT";
            case "Integer" -> "INT";
            case "String" -> "VARCHAR(255)";
            case "Boolean" -> "BOOLEAN";
            case "Double" -> "DOUBLE PRECISION";
            case "BigDecimal" -> "DECIMAL(19, 2)";
            case "LocalDate" -> "DATE";
            case "LocalDateTime" -> "TIMESTAMP";
            case "UUID" -> "UUID";
            default -> "VARCHAR(255)";
        };
    }
}
