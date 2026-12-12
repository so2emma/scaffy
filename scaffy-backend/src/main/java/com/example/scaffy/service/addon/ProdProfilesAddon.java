package com.example.scaffy.service.addon;

import com.example.scaffy.model.FeatureDescriptor;
import com.example.scaffy.service.GenContext;
import com.example.scaffy.service.GeneratorAddon;
import org.springframework.stereotype.Component;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Adds PostgreSQL production profile support to generated Spring Boot applications.
 * Keeps H2 as the dev default and adds application-dev.properties / application-prod.properties.
 */
@Component
public class ProdProfilesAddon implements GeneratorAddon {

    @Override
    public String id() {
        return "prodProfiles";
    }

    @Override
    public boolean appliesTo(String frameworkId) {
        return "SPRING_BOOT".equals(frameworkId);
    }

    @Override
    public List<FeatureDescriptor> features() {
        return List.of(new FeatureDescriptor(
                "prodProfiles",
                "PostgreSQL Production Profile",
                "Adds production-ready PostgreSQL configuration with environment-based credentials",
                false
        ));
    }

    @Override
    public int order() {
        return 40; // Before auth (50) and admin (100)
    }

    @Override
    public List<String> mavenDependencies(GenContext ctx) {
        return List.of(
                """
                <dependency>
                    <groupId>org.postgresql</groupId>
                    <artifactId>postgresql</artifactId>
                    <scope>runtime</scope>
                </dependency>"""
        );
    }

    @Override
    public List<String> applicationProperties(GenContext ctx) {
        // Add a comment pointing to the profile-specific files
        return List.of(
                "",
                "# Multi-profile configuration available:",
                "# - application-dev.properties (H2 in-memory, for local development)",
                "# - application-prod.properties (PostgreSQL, for production deployment)",
                "# Activate with: --spring.profiles.active=dev or --spring.profiles.active=prod"
        );
    }

    @Override
    public Map<String, String> files(GenContext ctx) throws Exception {
        Map<String, String> files = new HashMap<>();
        
        // Create application-dev.properties (explicit H2 config)
        Map<String, Object> devModel = new HashMap<>();
        devModel.put("projectName", ctx.projectName());
        devModel.put("flywayMigration", ctx.feature("flywayMigration"));
        
        String devProps = ctx.render("profiles/application-dev.properties.ftl", devModel);
        files.put("src/main/resources/application-dev.properties", devProps);
        
        // Create application-prod.properties (PostgreSQL config)
        Map<String, Object> prodModel = new HashMap<>();
        prodModel.put("projectName", ctx.projectName());
        prodModel.put("flywayMigration", ctx.feature("flywayMigration"));
        
        String prodProps = ctx.render("profiles/application-prod.properties.ftl", prodModel);
        files.put("src/main/resources/application-prod.properties", prodProps);
        
        return files;
    }
}
