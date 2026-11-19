package com.example.scaffy.service.migration;

import lombok.Data;
import lombok.Builder;

import java.util.ArrayList;
import java.util.List;

/**
 * Represents the differences between two database schemas (old and new diagrams).
 * Used to generate incremental Flyway migrations.
 */
@Data
@Builder
public class SchemaDiff {
    @Builder.Default
    private List<TableChange> addedTables = new ArrayList<>();
    
    @Builder.Default
    private List<TableChange> droppedTables = new ArrayList<>();
    
    @Builder.Default
    private List<ColumnChange> addedColumns = new ArrayList<>();
    
    @Builder.Default
    private List<ColumnChange> droppedColumns = new ArrayList<>();
    
    @Builder.Default
    private List<ColumnChange> modifiedColumns = new ArrayList<>();
    
    @Builder.Default
    private List<ConstraintChange> addedConstraints = new ArrayList<>();
    
    @Builder.Default
    private List<ConstraintChange> droppedConstraints = new ArrayList<>();
    
    @Builder.Default
    private List<ForeignKeyChange> addedForeignKeys = new ArrayList<>();
    
    @Builder.Default
    private List<ForeignKeyChange> droppedForeignKeys = new ArrayList<>();
    
    /**
     * Returns true if there are any changes between the schemas.
     */
    public boolean hasChanges() {
        return !addedTables.isEmpty() || !droppedTables.isEmpty() ||
               !addedColumns.isEmpty() || !droppedColumns.isEmpty() ||
               !modifiedColumns.isEmpty() || !addedConstraints.isEmpty() ||
               !droppedConstraints.isEmpty() || !addedForeignKeys.isEmpty() ||
               !droppedForeignKeys.isEmpty();
    }
    
    /**
     * Returns true if there are any destructive changes (dropping tables or columns).
     */
    public boolean hasDestructiveChanges() {
        return !droppedTables.isEmpty() || !droppedColumns.isEmpty();
    }
    
    @Data
    @Builder
    public static class TableChange {
        private String tableName;
        private String entityName;
        @Builder.Default
        private List<TableColumn> columns = new ArrayList<>();
    }
    
    @Data
    @Builder
    public static class TableColumn {
        private String columnName;
        private String sqlType;
        private boolean nullable;
        private boolean primaryKey;
        private boolean unique;
        private String defaultValue;
    }
    
    @Data
    @Builder
    public static class ColumnChange {
        private String tableName;
        private String columnName;
        private String oldType;
        private String newType;
        private Boolean oldNullable;
        private Boolean newNullable;
        private Boolean oldUnique;
        private Boolean newUnique;
        private String defaultValue;
    }
    
    @Data
    @Builder
    public static class ConstraintChange {
        private String tableName;
        private String columnName;
        private ConstraintType type; // UNIQUE, NOT_NULL
        private boolean adding; // true for ADD, false for DROP
    }
    
    @Data
    @Builder
    public static class ForeignKeyChange {
        private String tableName;
        private String constraintName;
        private String columnName;
        private String referencedTable;
        private String referencedColumn;
    }
    
    public enum ConstraintType {
        UNIQUE,
        NOT_NULL
    }
}
