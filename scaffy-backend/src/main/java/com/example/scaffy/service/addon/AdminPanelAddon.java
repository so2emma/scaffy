package com.example.scaffy.service.addon;

import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.EntityDto;
import com.example.scaffy.model.FeatureDescriptor;
import com.example.scaffy.service.GenContext;
import com.example.scaffy.service.GeneratorAddon;
import org.springframework.stereotype.Component;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Generates an admin panel for CRUD operations on all entities in the diagram.
 * Requires authRoles addon to be enabled for security.
 */
@Component
public class AdminPanelAddon implements GeneratorAddon {

    @Override
    public String id() {
        return "adminPanel";
    }

    @Override
    public boolean appliesTo(String frameworkId) {
        return "SPRING_BOOT".equals(frameworkId);
    }

    @Override
    public boolean enabled(DiagramDto diagram) {
        // Check our own toggle FIRST. applyAddons() calls enabled() on every registered addon for
        // every generation, so validating the authRoles dependency before this check would fail
        // every request that simply does not want an admin panel.
        if (!diagram.isFeatureEnabled(id())) {
            return false;
        }
        // Admin panel exposes full CRUD over every table, so refuse to generate it unauthenticated.
        if (!diagram.isFeatureEnabled("authRoles")) {
            throw new IllegalStateException(
                    "adminPanel feature requires authRoles to be enabled. " +
                    "An unauthenticated admin panel would be a serious security vulnerability."
            );
        }
        return true;
    }

    @Override
    public List<FeatureDescriptor> features() {
        return List.of(new FeatureDescriptor(
                "adminPanel",
                "Admin Panel",
                "Web-based admin UI for CRUD operations on all entities (requires authRoles)",
                false
        ));
    }

    @Override
    public Map<String, String> files(GenContext ctx) throws Exception {
        Map<String, String> files = new HashMap<>();
        String pkg = ctx.packagePath();

        // Admin REST controller
        // Own subpackage so an entity named "Admin" in the diagram cannot collide with this file.
        files.put(pkg + "admin/AdminController.java", ctx.render("admin/AdminController.java.ftl", buildModel(ctx)));

        // Admin HTML UI (single-page application)
        files.put("src/main/resources/static/admin.html", ctx.render("admin/admin.html.ftl", buildModel(ctx)));

        return files;
    }

    @Override
    public int order() {
        return 100; // Run after auth addon (which is 50)
    }

    private Map<String, Object> buildModel(GenContext ctx) {
        Map<String, Object> model = new HashMap<>(ctx.rootModel());
        
        // Prepare entity metadata for admin panel
        List<Map<String, Object>> adminEntities = ctx.diagram().getEntities().stream()
                .map(entity -> buildEntityMetadata(entity, ctx))
                .toList();
        
        model.put("adminEntities", adminEntities);
        return model;
    }

    private Map<String, Object> buildEntityMetadata(EntityDto entity, GenContext ctx) {
        Map<String, Object> meta = new HashMap<>();
        meta.put("name", entity.getName());
        meta.put("nameLower", entity.getName().toLowerCase());
        meta.put("nameKebab", toKebabCase(entity.getName()));
        meta.put("tableName", entity.getTableName());
        meta.put("idType", ctx.entityIdTypes().get(entity.getName()));
        
        // Prepare attributes for display
        List<Map<String, Object>> attrs = entity.getAttributes().stream()
                .map(attr -> {
                    Map<String, Object> attrMap = new HashMap<>();
                    attrMap.put("name", attr.getName());
                    attrMap.put("type", attr.getType());
                    attrMap.put("primaryKey", attr.isPrimaryKey());
                    attrMap.put("nullable", attr.isNullable());
                    return attrMap;
                })
                .toList();
        meta.put("attributes", attrs);
        
        return meta;
    }

    private String toKebabCase(String str) {
        if (str == null) return "";
        return str.replaceAll("([a-z])([A-Z])", "$1-$2").toLowerCase();
    }
}
