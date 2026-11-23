package com.example.scaffy.service.addon;

import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.FeatureDescriptor;
import com.example.scaffy.model.WorkflowIntegrationSpec;
import com.example.scaffy.service.GenContext;
import com.example.scaffy.service.GeneratorAddon;
import com.example.scaffy.service.codegen.SpringServiceSupportEmitter;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Adds authentication and role-based authorization to generated Spring Boot applications.
 * Emits User/Role entities, JWT authentication, and Spring Security configuration.
 */
@Component
public class AuthRolesAddon implements GeneratorAddon {

    @Override
    public String id() {
        return "authRoles";
    }

    @Override
    public boolean appliesTo(String frameworkId) {
        return "SPRING_BOOT".equals(frameworkId);
    }

    @Override
    public List<FeatureDescriptor> features() {
        return List.of(new FeatureDescriptor(
                "authRoles",
                "Authentication & Roles",
                "JWT-based authentication with USER and ADMIN roles, securing all CRUD endpoints",
                false
        ));
    }

    @Override
    public List<String> mavenDependencies(GenContext ctx) {
        return List.of(
                """
                <dependency>
                    <groupId>org.springframework.boot</groupId>
                    <artifactId>spring-boot-starter-security</artifactId>
                </dependency>""",
                """
                <dependency>
                    <groupId>io.jsonwebtoken</groupId>
                    <artifactId>jjwt-api</artifactId>
                    <version>0.12.3</version>
                </dependency>""",
                """
                <dependency>
                    <groupId>io.jsonwebtoken</groupId>
                    <artifactId>jjwt-impl</artifactId>
                    <version>0.12.3</version>
                    <scope>runtime</scope>
                </dependency>""",
                """
                <dependency>
                    <groupId>io.jsonwebtoken</groupId>
                    <artifactId>jjwt-jackson</artifactId>
                    <version>0.12.3</version>
                    <scope>runtime</scope>
                </dependency>"""
        );
    }

    @Override
    public List<String> applicationProperties(GenContext ctx) {
        return List.of(
                "",
                "# JWT Configuration",
                "jwt.secret=${JWT_SECRET:dev-secret-key-change-in-production-min-256-bits-required-for-hs256-algorithm}",
                "jwt.expiration=86400000"
        );
    }

    @Override
    public Map<String, String> files(GenContext ctx) throws Exception {
        Map<String, String> files = new HashMap<>();
        // Everything this addon emits lives under an "auth" subpackage so it can never collide
        // with files generated from the user's diagram (a "User" or "Role" entity is common).
        String pkg = ctx.packagePath() + "auth/";

        // Security entities
        files.put(pkg + "entity/User.java", ctx.render("auth/User.java.ftl", buildModel(ctx)));
        files.put(pkg + "entity/Role.java", ctx.render("auth/Role.java.ftl", buildModel(ctx)));

        // DTOs
        files.put(pkg + "dto/LoginRequestDto.java", ctx.render("auth/LoginRequestDto.java.ftl", buildModel(ctx)));
        files.put(pkg + "dto/RegisterRequestDto.java", ctx.render("auth/RegisterRequestDto.java.ftl", buildModel(ctx)));
        files.put(pkg + "dto/AuthResponseDto.java", ctx.render("auth/AuthResponseDto.java.ftl", buildModel(ctx)));

        // JWT utilities
        files.put(pkg + "security/JwtTokenProvider.java", ctx.render("auth/JwtTokenProvider.java.ftl", buildModel(ctx)));
        files.put(pkg + "security/JwtAuthenticationFilter.java", ctx.render("auth/JwtAuthenticationFilter.java.ftl", buildModel(ctx)));
        files.put(pkg + "security/CustomUserDetailsService.java", ctx.render("auth/CustomUserDetailsService.java.ftl", buildModel(ctx)));

        // Security configuration
        files.put(pkg + "config/SecurityConfig.java", ctx.render("auth/SecurityConfig.java.ftl", buildModel(ctx)));

        // Repositories
        files.put(pkg + "repository/UserRepository.java", ctx.render("auth/UserRepository.java.ftl", buildModel(ctx)));
        files.put(pkg + "repository/RoleRepository.java", ctx.render("auth/RoleRepository.java.ftl", buildModel(ctx)));

        // Services
        files.put(pkg + "service/AuthService.java", ctx.render("auth/AuthService.java.ftl", buildModel(ctx)));
        files.put(pkg + "service/impl/AuthServiceImpl.java", ctx.render("auth/AuthServiceImpl.java.ftl", buildModel(ctx)));

        // Controller
        files.put(pkg + "controller/AuthController.java", ctx.render("auth/AuthController.java.ftl", buildModel(ctx)));

        // Flyway migration for auth tables if Flyway is enabled
        if (ctx.feature("flywayMigration")) {
            files.put("src/main/resources/db/migration/V2__auth_tables.sql", ctx.render("auth/V2__auth_tables.sql.ftl", buildModel(ctx)));
        }

        return files;
    }

    @Override
    public int order() {
        return 50; // Run before admin panel (which is 100 by default)
    }

    private Map<String, Object> buildModel(GenContext ctx) {
        Map<String, Object> model = new HashMap<>(ctx.rootModel());
        SpringServiceSupportEmitter.ServiceUsageSummary svc = SpringServiceSupportEmitter.analyze(ctx.diagram());
        
        // Add entity & standalone service controller paths for URL-based security rules
        Set<String> apiPaths = new LinkedHashSet<>();
        if (svc.hasServices() && !svc.restBasePaths().isEmpty()) {
            apiPaths.addAll(svc.restBasePaths());
        } else {
            ctx.diagram().getEntities().forEach(e -> apiPaths.add("/api/" + toKebabCase(e.getName()) + "/**"));
        }
        model.put("entityApiPaths", new ArrayList<>(apiPaths));

        WorkflowIntegrationSpec wf = ctx.diagram().getWorkflowIntegration();
        boolean workflowBackgroundJobs = (wf != null && wf.isBackgroundJobsEnabled())
                || svc.usesBackgroundJobs()
                || ctx.feature("backgroundJobs");
        boolean hasWorkflowApis = wf != null && wf.getApiPaths() != null && !wf.getApiPaths().isEmpty();

        Set<String> secretSet = new LinkedHashSet<>();
        if (wf != null && wf.getSecretWebhookPaths() != null) {
            wf.getSecretWebhookPaths().stream().map(this::sanitizeRoutePath).filter(p -> !p.isEmpty()).forEach(secretSet::add);
        }
        svc.secretWebhookPaths().stream().map(this::sanitizeRoutePath).filter(p -> !p.isEmpty()).forEach(secretSet::add);

        Set<String> publicSet = new LinkedHashSet<>();
        if (wf != null && wf.getPublicWebhookPaths() != null) {
            wf.getPublicWebhookPaths().stream().map(this::sanitizeRoutePath).filter(p -> !p.isEmpty()).forEach(publicSet::add);
        }
        svc.publicWebhookPaths().stream().map(this::sanitizeRoutePath).filter(p -> !p.isEmpty()).forEach(publicSet::add);

        model.put("workflowBackgroundJobs", workflowBackgroundJobs);
        model.put("hasWorkflowApis", hasWorkflowApis);
        model.put("workflowSecretWebhookPaths", new ArrayList<>(secretSet));
        model.put("workflowPublicWebhookPaths", new ArrayList<>(publicSet));
        
        return model;
    }

    private String sanitizeRoutePath(String raw) {
        if (raw == null) return "";
        String cleaned = raw.trim().replace("\"", "").replace("\\", "");
        if (cleaned.isEmpty()) return "";
        return cleaned.startsWith("/") ? cleaned : "/" + cleaned;
    }

    private String toKebabCase(String str) {
        if (str == null) return "";
        return str.replaceAll("([a-z])([A-Z])", "$1-$2").toLowerCase();
    }
}
