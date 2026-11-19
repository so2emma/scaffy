package com.example.scaffy.service.migration;

import com.example.scaffy.model.AttributeDto;
import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.EntityDto;
import com.example.scaffy.model.RelationshipDto;
import org.springframework.stereotype.Service;

import java.util.*;
import java.util.stream.Collectors;

/**
 * Computes the difference between two database schemas represented as DiagramDto objects.
 * Identifies added/dropped tables, columns, constraints, and foreign keys.
 */
@Service
public class SchemaDiffService {

    /**
     * Computes the schema differences between an old and new diagram.
     * 
     * @param oldDiagram The original diagram (baseline)
     * @param newDiagram The evolved diagram
     * @return A SchemaDiff object containing all detected changes
     */
    public SchemaDiff computeDiff(DiagramDto oldDiagram, DiagramDto newDiagram) {
        SchemaDiff.SchemaDiffBuilder diff = SchemaDiff.builder();
        
        // Build maps for easy lookup
        Map<String, EntityDto> oldEntities = toMap(oldDiagram.getEntities());
        Map<String, EntityDto> newEntities = toMap(newDiagram.getEntities());
        
        // Find added and dropped tables
        Set<String> oldNames = oldEntities.keySet();
        Set<String> newNames = newEntities.keySet();
        
        List<SchemaDiff.TableChange> addedTables = new ArrayList<>();
        for (String name : newNames) {
            if (!oldNames.contains(name)) {
                EntityDto entity = newEntities.get(name);
                List<SchemaDiff.TableColumn> columns = new ArrayList<>();
                
                // Convert all attributes to TableColumn with SQL types
                if (entity.getAttributes() != null) {
                    for (AttributeDto attr : entity.getAttributes()) {
                        columns.add(SchemaDiff.TableColumn.builder()
                                .columnName(toColumnName(attr.getName()))
                                .sqlType(mapType(attr.getType(), attr))
                                .nullable(attr.isNullable())
                                .primaryKey(attr.isPrimaryKey())
                                .unique(attr.isUnique())
                                .defaultValue(attr.getDefaultValue())
                                .build());
                    }
                }
                
                addedTables.add(SchemaDiff.TableChange.builder()
                        .tableName(getTableName(entity))
                        .entityName(name)
                        .columns(columns)
                        .build());
            }
        }
        if (!addedTables.isEmpty()) {
            diff.addedTables(addedTables);
        }
        
        for (String name : oldNames) {
            if (!newNames.contains(name)) {
                EntityDto entity = oldEntities.get(name);
                diff.droppedTables(List.of(SchemaDiff.TableChange.builder()
                        .tableName(getTableName(entity))
                        .entityName(name)
                        .build()));
            }
        }
        
        // Analyze tables that exist in both schemas
        for (String name : newNames) {
            if (oldNames.contains(name)) {
                EntityDto oldEntity = oldEntities.get(name);
                EntityDto newEntity = newEntities.get(name);
                analyzeTableChanges(oldEntity, newEntity, diff);
            }
        }
        
        // Analyze relationships for foreign key changes
        analyzeRelationshipChanges(oldDiagram, newDiagram, diff);
        
        return diff.build();
    }
    
    private void analyzeTableChanges(EntityDto oldEntity, EntityDto newEntity, 
                                      SchemaDiff.SchemaDiffBuilder diff) {
        String tableName = getTableName(newEntity);
        
        Map<String, AttributeDto> oldAttrs = toAttrMap(oldEntity.getAttributes());
        Map<String, AttributeDto> newAttrs = toAttrMap(newEntity.getAttributes());
        
        Set<String> oldAttrNames = oldAttrs.keySet();
        Set<String> newAttrNames = newAttrs.keySet();
        
        List<SchemaDiff.ColumnChange> added = new ArrayList<>();
        List<SchemaDiff.ColumnChange> dropped = new ArrayList<>();
        List<SchemaDiff.ColumnChange> modified = new ArrayList<>();
        List<SchemaDiff.ConstraintChange> addedConstraints = new ArrayList<>();
        List<SchemaDiff.ConstraintChange> droppedConstraints = new ArrayList<>();
        
        // Added columns
        for (String attrName : newAttrNames) {
            if (!oldAttrNames.contains(attrName)) {
                AttributeDto attr = newAttrs.get(attrName);
                if (!attr.isPrimaryKey()) { // PKs are handled during table creation
                    added.add(SchemaDiff.ColumnChange.builder()
                            .tableName(tableName)
                            .columnName(toColumnName(attrName))
                            .newType(mapType(attr.getType(), attr))
                            .newNullable(attr.isNullable())
                            .newUnique(attr.isUnique())
                            .defaultValue(attr.getDefaultValue())
                            .build());
                }
            }
        }
        
        // Dropped columns
        for (String attrName : oldAttrNames) {
            if (!newAttrNames.contains(attrName)) {
                AttributeDto attr = oldAttrs.get(attrName);
                if (!attr.isPrimaryKey()) {
                    dropped.add(SchemaDiff.ColumnChange.builder()
                            .tableName(tableName)
                            .columnName(toColumnName(attrName))
                            .oldType(mapType(attr.getType(), attr))
                            .oldNullable(attr.isNullable())
                            .build());
                }
            }
        }
        
        // Modified columns
        for (String attrName : newAttrNames) {
            if (oldAttrNames.contains(attrName)) {
                AttributeDto oldAttr = oldAttrs.get(attrName);
                AttributeDto newAttr = newAttrs.get(attrName);
                
                if (oldAttr.isPrimaryKey() && newAttr.isPrimaryKey()) {
                    continue; // Skip PK modifications
                }
                
                String oldType = mapType(oldAttr.getType(), oldAttr);
                String newType = mapType(newAttr.getType(), newAttr);
                boolean typeChanged = !oldType.equals(newType);
                boolean nullabilityChanged = oldAttr.isNullable() != newAttr.isNullable();
                boolean uniqueChanged = oldAttr.isUnique() != newAttr.isUnique();
                
                if (typeChanged || nullabilityChanged) {
                    modified.add(SchemaDiff.ColumnChange.builder()
                            .tableName(tableName)
                            .columnName(toColumnName(attrName))
                            .oldType(oldType)
                            .newType(newType)
                            .oldNullable(oldAttr.isNullable())
                            .newNullable(newAttr.isNullable())
                            .oldUnique(oldAttr.isUnique())
                            .newUnique(newAttr.isUnique())
                            .build());
                }
                
                // Handle UNIQUE constraint changes separately
                if (uniqueChanged && !typeChanged && !nullabilityChanged) {
                    if (newAttr.isUnique()) {
                        addedConstraints.add(SchemaDiff.ConstraintChange.builder()
                                .tableName(tableName)
                                .columnName(toColumnName(attrName))
                                .type(SchemaDiff.ConstraintType.UNIQUE)
                                .adding(true)
                                .build());
                    } else {
                        droppedConstraints.add(SchemaDiff.ConstraintChange.builder()
                                .tableName(tableName)
                                .columnName(toColumnName(attrName))
                                .type(SchemaDiff.ConstraintType.UNIQUE)
                                .adding(false)
                                .build());
                    }
                }
            }
        }
        
        if (!added.isEmpty()) diff.addedColumns(added);
        if (!dropped.isEmpty()) diff.droppedColumns(dropped);
        if (!modified.isEmpty()) diff.modifiedColumns(modified);
        if (!addedConstraints.isEmpty()) diff.addedConstraints(addedConstraints);
        if (!droppedConstraints.isEmpty()) diff.droppedConstraints(droppedConstraints);
    }
    
    private void analyzeRelationshipChanges(DiagramDto oldDiagram, DiagramDto newDiagram,
                                             SchemaDiff.SchemaDiffBuilder diff) {
        Set<String> oldFKs = extractForeignKeys(oldDiagram);
        Set<String> newFKs = extractForeignKeys(newDiagram);
        
        Map<String, EntityDto> newEntities = toMap(newDiagram.getEntities());
        
        List<SchemaDiff.ForeignKeyChange> added = new ArrayList<>();
        List<SchemaDiff.ForeignKeyChange> dropped = new ArrayList<>();
        
        // Added FKs
        for (String fkKey : newFKs) {
            if (!oldFKs.contains(fkKey)) {
                String[] parts = fkKey.split(":");
                String tableName = parts[0];
                String columnName = parts[1];
                String refTable = parts[2];
                String refColumn = parts[3];
                
                added.add(SchemaDiff.ForeignKeyChange.builder()
                        .tableName(tableName)
                        .constraintName("fk_" + tableName + "_" + columnName)
                        .columnName(columnName)
                        .referencedTable(refTable)
                        .referencedColumn(refColumn)
                        .build());
            }
        }
        
        // Dropped FKs
        for (String fkKey : oldFKs) {
            if (!newFKs.contains(fkKey)) {
                String[] parts = fkKey.split(":");
                String tableName = parts[0];
                String columnName = parts[1];
                
                dropped.add(SchemaDiff.ForeignKeyChange.builder()
                        .tableName(tableName)
                        .constraintName("fk_" + tableName + "_" + columnName)
                        .columnName(columnName)
                        .build());
            }
        }
        
        if (!added.isEmpty()) diff.addedForeignKeys(added);
        if (!dropped.isEmpty()) diff.droppedForeignKeys(dropped);
    }
    
    /**
     * Extracts a set of foreign key identifiers from relationships.
     * Format: "tableName:columnName:refTable:refColumn"
     */
    private Set<String> extractForeignKeys(DiagramDto diagram) {
        Set<String> fks = new HashSet<>();
        Map<String, EntityDto> entities = toMap(diagram.getEntities());
        
        if (diagram.getRelationships() == null) {
            return fks;
        }
        
        for (RelationshipDto rel : diagram.getRelationships()) {
            String fromEntity = rel.getFrom();
            String toEntity = rel.getTo();
            
            if (!entities.containsKey(fromEntity) || !entities.containsKey(toEntity)) {
                continue;
            }
            
            EntityDto fromEntityDto = entities.get(fromEntity);
            EntityDto toEntityDto = entities.get(toEntity);
            
            String fromTable = getTableName(fromEntityDto);
            String toTable = getTableName(toEntityDto);
            String toPk = getPrimaryKeyColumn(toEntityDto);
            
            // MANY_TO_ONE and owning side of ONE_TO_ONE create FK on source table
            if ("MANY_TO_ONE".equals(rel.getType())) {
                String columnName = toColumnName(rel.getFromField()) + "_id";
                fks.add(fromTable + ":" + columnName + ":" + toTable + ":" + toPk);
            } else if ("ONE_TO_ONE".equals(rel.getType()) && rel.getFromField() != null) {
                // Owning side determined by fromField presence
                String columnName = toColumnName(rel.getFromField()) + "_id";
                fks.add(fromTable + ":" + columnName + ":" + toTable + ":" + toPk);
            } else if ("MANY_TO_MANY".equals(rel.getType())) {
                // Join table FKs
                String joinTable = rel.getJoinTable() != null ? rel.getJoinTable() : 
                        fromTable + "_" + toTable;
                String fromPk = getPrimaryKeyColumn(fromEntityDto);
                fks.add(joinTable + ":" + fromTable + "_id:" + fromTable + ":" + fromPk);
                fks.add(joinTable + ":" + toTable + "_id:" + toTable + ":" + toPk);
            }
        }
        
        return fks;
    }
    
    private Map<String, EntityDto> toMap(List<EntityDto> entities) {
        if (entities == null) return new HashMap<>();
        return entities.stream()
                .collect(Collectors.toMap(EntityDto::getName, e -> e));
    }
    
    private Map<String, AttributeDto> toAttrMap(List<AttributeDto> attributes) {
        if (attributes == null) return new HashMap<>();
        return attributes.stream()
                .collect(Collectors.toMap(AttributeDto::getName, a -> a));
    }
    
    private String getTableName(EntityDto entity) {
        if (entity.getTableName() != null && !entity.getTableName().isEmpty()) {
            return entity.getTableName();
        }
        return toColumnName(entity.getName());
    }
    
    private String getPrimaryKeyColumn(EntityDto entity) {
        if (entity.getAttributes() == null) return "id";
        for (AttributeDto attr : entity.getAttributes()) {
            if (attr.isPrimaryKey()) {
                return toColumnName(attr.getName());
            }
        }
        return "id";
    }
    
    private String toColumnName(String name) {
        // Convert camelCase to snake_case
        return name.replaceAll("([a-z])([A-Z])", "$1_$2").toLowerCase();
    }
    
    private String mapType(String javaType, AttributeDto attr) {
        if ("Enum".equals(javaType)) {
            return "VARCHAR(50)";
        }
        if ("String".equals(javaType) && attr.getValidation() != null 
                && attr.getValidation().getMaxSize() != null) {
            return "VARCHAR(" + attr.getValidation().getMaxSize() + ")";
        }
        
        return switch (javaType) {
            case "Long" -> "BIGINT";
            case "Integer" -> "INT";
            case "String" -> "VARCHAR(255)";
            case "Boolean" -> "BOOLEAN";
            case "Double" -> "DOUBLE";
            case "BigDecimal" -> "DECIMAL(19, 2)";
            case "LocalDate" -> "DATE";
            case "LocalDateTime" -> "TIMESTAMP";
            case "UUID" -> "UUID";
            default -> "VARCHAR(255)";
        };
    }
}
