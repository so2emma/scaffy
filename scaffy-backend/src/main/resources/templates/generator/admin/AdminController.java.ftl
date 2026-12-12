package ${basePackage}.admin;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationContext;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.*;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * Admin controller providing metadata and CRUD operations for all entities.
 * Secured to ADMIN role only.
 */
@RestController
@RequestMapping("/api/admin")
@PreAuthorize("hasRole('ADMIN')")
public class AdminController {

    @Autowired
    private ApplicationContext applicationContext;

    /**
     * Returns metadata about all entities in the system
     */
    @GetMapping("/entities")
    public ResponseEntity<List<Map<String, Object>>> getEntities() {
        List<Map<String, Object>> entities = List.of(
<#list adminEntities as entity>
            Map.of(
                "name", "${entity.name}",
                "tableName", "${entity.tableName}",
                "apiPath", "${entity.nameKebab}",
                "attributes", List.of(
<#list entity.attributes as attr>
                    Map.of("name", "${attr.name}", "type", "${attr.type}", "primaryKey", ${attr.primaryKey?c}, "nullable", ${attr.nullable?c})<#if attr_has_next>,</#if>
</#list>
                )
            )<#if entity_has_next>,</#if>
</#list>
        );
        return ResponseEntity.ok(entities);
    }

    /**
     * Generic list endpoint for any entity
     */
    @GetMapping("/data/{entity}")
    public ResponseEntity<?> listEntities(@PathVariable String entity) {
        try {
            JpaRepository<?, ?> repository = getRepository(entity);
            List<?> data = repository.findAll();
            return ResponseEntity.ok(data);
        } catch (Exception e) {
            return ResponseEntity.badRequest().body(Map.of("error", e.getMessage()));
        }
    }

    /**
     * Generic get by ID endpoint
     */
    @GetMapping("/data/{entity}/{id}")
    public ResponseEntity<?> getEntity(@PathVariable String entity, @PathVariable String id) {
        try {
            JpaRepository<Object, Object> repository = getRepository(entity);
            Object typedId = convertId(entity, id);
            Optional<Object> data = repository.findById(typedId);
            return data.map(ResponseEntity::ok)
                    .orElse(ResponseEntity.notFound().build());
        } catch (Exception e) {
            return ResponseEntity.badRequest().body(Map.of("error", e.getMessage()));
        }
    }

    /**
     * Generic delete endpoint
     */
    @DeleteMapping("/data/{entity}/{id}")
    public ResponseEntity<?> deleteEntity(@PathVariable String entity, @PathVariable String id) {
        try {
            JpaRepository<Object, Object> repository = getRepository(entity);
            Object typedId = convertId(entity, id);
            if (repository.existsById(typedId)) {
                repository.deleteById(typedId);
                return ResponseEntity.ok(Map.of("message", "Deleted successfully"));
            } else {
                return ResponseEntity.notFound().build();
            }
        } catch (Exception e) {
            return ResponseEntity.badRequest().body(Map.of("error", e.getMessage()));
        }
    }

    @SuppressWarnings("unchecked")
    private <T, ID> JpaRepository<T, ID> getRepository(String entity) {
        String repositoryName = entity.substring(0, 1).toUpperCase() + entity.substring(1) + "Repository";
        String beanName = entity.substring(0, 1).toLowerCase() + entity.substring(1) + "Repository";
        return (JpaRepository<T, ID>) applicationContext.getBean(beanName);
    }

    private Object convertId(String entity, String idStr) {
        // Map entity names to their ID types
        Map<String, String> idTypes = Map.of(
<#list adminEntities as entity>
            "${entity.nameLower}", "${entity.idType}"<#if entity_has_next>,</#if>
</#list>
        );
        
        String idType = idTypes.getOrDefault(entity.toLowerCase(), "Long");
        
        return switch (idType) {
            case "Long" -> Long.parseLong(idStr);
            case "Integer" -> Integer.parseInt(idStr);
            case "UUID" -> java.util.UUID.fromString(idStr);
            default -> idStr;
        };
    }
}
