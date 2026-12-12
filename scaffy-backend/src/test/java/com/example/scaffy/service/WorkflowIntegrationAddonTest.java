package com.example.scaffy.service;

import com.example.scaffy.model.AttributeDto;
import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.EntityDto;
import com.example.scaffy.model.RelationshipDto;
import com.example.scaffy.model.WorkflowIntegrationSpec;
import com.example.scaffy.service.addon.AuthRolesAddon;
import com.example.scaffy.service.addon.WorkflowIntegrationAddon;
import com.example.scaffy.service.impl.SpringBootCodeGenerator;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;

/**
 * Verifies backend <-> workflow integration:
 * <ul>
 *   <li>Flyway V3__workflow_jobs.sql migration when background jobs &amp; Flyway are enabled</li>
 *   <li>spring-boot-starter-mail &amp; mail fallback properties when workflows send email</li>
 *   <li>SecurityConfig rules for /api/workflows/**, /api/workflow-jobs/**, and webhooks</li>
 *   <li>Full compilation of a generated Spring Boot project with workflow integration enabled</li>
 * </ul>
 */
public class WorkflowIntegrationAddonTest {

    private SpringBootCodeGenerator generator() {
        return new SpringBootCodeGenerator(List.of(
                new AuthRolesAddon(),
                new WorkflowIntegrationAddon()
        ));
    }

    private DiagramDto baseOrderDiagram() {
        DiagramDto diagram = new DiagramDto();
        diagram.setProjectName("OrderFlow");
        diagram.setBasePackage("com.example.orderflow");
        EntityDto customer = new EntityDto("Customer", "customers", List.of(
                new AttributeDto("id", "Long", null, true, false, true, null),
                new AttributeDto("email", "String", null, false, false, true, null)
        ), false);
        EntityDto order = new EntityDto("PurchaseOrder", "purchase_orders", List.of(
                new AttributeDto("id", "Long", null, true, false, true, null),
                new AttributeDto("status", "Enum", List.of("PENDING", "PAID", "SHIPPED"), false, false, false, null),
                new AttributeDto("total", "BigDecimal", null, false, false, false, null)
        ), true);
        diagram.setEntities(List.of(customer, order));
        diagram.setRelationships(List.of(
                new RelationshipDto("PurchaseOrder", "Customer", "MANY_TO_ONE", "customer", "orders", true, true, List.of("PERSIST"), null)
        ));
        return diagram;
    }

    @Test
    public void emitsMailDependencyOnlyWhenWorkflowsUseMail() throws Exception {
        DiagramDto withMail = baseOrderDiagram();
        WorkflowIntegrationSpec mailSpec = new WorkflowIntegrationSpec();
        mailSpec.setHasWorkflows(true);
        mailSpec.setUsesMail(true);
        withMail.setWorkflowIntegration(mailSpec);

        Map<String, String> filesWithMail = generator().buildProjectFiles(withMail);
        assertTrue(filesWithMail.get("pom.xml").contains("spring-boot-starter-mail"),
                "pom.xml must include spring-boot-starter-mail when workflows send email");
        assertTrue(filesWithMail.get("src/main/resources/application.properties").contains("scaffy.workflows.mail.enabled=false"),
                "application.properties should default workflow mail to safe log-only fallback");

        DiagramDto withoutMail = baseOrderDiagram();
        WorkflowIntegrationSpec noMailSpec = new WorkflowIntegrationSpec();
        noMailSpec.setHasWorkflows(true);
        noMailSpec.setUsesMail(false);
        withoutMail.setWorkflowIntegration(noMailSpec);

        Map<String, String> filesWithoutMail = generator().buildProjectFiles(withoutMail);
        assertFalse(filesWithoutMail.get("pom.xml").contains("spring-boot-starter-mail"),
                "pom.xml must not include spring-boot-starter-mail when no workflow sends email");
    }

    @Test
    public void emitsFlywayWorkflowJobsMigrationWithAndWithoutAuthRoles() throws Exception {
        DiagramDto diagram = baseOrderDiagram();
        diagram.setFlywayMigration(true);
        WorkflowIntegrationSpec spec = new WorkflowIntegrationSpec();
        spec.setHasWorkflows(true);
        spec.setBackgroundJobsEnabled(true);
        diagram.setWorkflowIntegration(spec);

        Map<String, String> filesNoAuth = generator().buildProjectFiles(diagram);
        assertTrue(filesNoAuth.containsKey("src/main/resources/db/migration/V1__init.sql"));
        assertFalse(filesNoAuth.containsKey("src/main/resources/db/migration/V2__auth_tables.sql"));
        assertTrue(filesNoAuth.containsKey("src/main/resources/db/migration/V3__workflow_jobs.sql"),
                "V3__workflow_jobs.sql should be emitted when Flyway + background jobs are enabled");
        String sql = filesNoAuth.get("src/main/resources/db/migration/V3__workflow_jobs.sql");
        assertTrue(sql.contains("CREATE TABLE workflow_jobs"));
        assertTrue(sql.contains("next_retry_at TIMESTAMP"));

        // With authRoles enabled too, V2 and V3 must coexist without collisions
        Map<String, Boolean> features = new HashMap<>();
        features.put("authRoles", true);
        features.put("flywayMigration", true);
        diagram.setEnabledFeatures(features);
        Map<String, String> filesWithAuth = generator().buildProjectFiles(diagram);
        assertTrue(filesWithAuth.containsKey("src/main/resources/db/migration/V2__auth_tables.sql"));
        assertTrue(filesWithAuth.containsKey("src/main/resources/db/migration/V3__workflow_jobs.sql"));
    }

    @Test
    public void omitsWorkflowJobsMigrationWhenFlywayOrBackgroundJobsDisabled() throws Exception {
        DiagramDto noFlyway = baseOrderDiagram();
        noFlyway.setFlywayMigration(false);
        WorkflowIntegrationSpec spec = new WorkflowIntegrationSpec();
        spec.setHasWorkflows(true);
        spec.setBackgroundJobsEnabled(true);
        noFlyway.setWorkflowIntegration(spec);
        assertFalse(generator().buildProjectFiles(noFlyway)
                .containsKey("src/main/resources/db/migration/V3__workflow_jobs.sql"));

        DiagramDto noBg = baseOrderDiagram();
        noBg.setFlywayMigration(true);
        WorkflowIntegrationSpec syncSpec = new WorkflowIntegrationSpec();
        syncSpec.setHasWorkflows(true);
        syncSpec.setBackgroundJobsEnabled(false);
        noBg.setWorkflowIntegration(syncSpec);
        assertFalse(generator().buildProjectFiles(noBg)
                .containsKey("src/main/resources/db/migration/V3__workflow_jobs.sql"));
    }

    @Test
    public void configuresSpringSecurityRulesForWorkflowEndpoints() throws Exception {
        DiagramDto diagram = baseOrderDiagram();
        diagram.setEnabledFeatures(Map.of("authRoles", true));
        WorkflowIntegrationSpec spec = new WorkflowIntegrationSpec();
        spec.setHasWorkflows(true);
        spec.setBackgroundJobsEnabled(true);
        spec.setApiPaths(List.of("/api/workflows/place-order"));
        spec.setSecretWebhookPaths(List.of("/webhooks/stripe"));
        diagram.setWorkflowIntegration(spec);

        Map<String, String> files = generator().buildProjectFiles(diagram);
        String securityConfig = files.get("src/main/java/com/example/orderflow/auth/config/SecurityConfig.java");
        assertNotNull(securityConfig);
        assertTrue(securityConfig.contains(".requestMatchers(\"/api/workflow-jobs/**\").hasRole(\"ADMIN\")"),
                "Background job endpoints must require ADMIN role");
        assertTrue(securityConfig.contains(".requestMatchers(\"/webhooks/stripe\").permitAll()"),
                "Secret-verified webhooks must bypass JWT filter so X-Webhook-Secret controller auth runs");
        assertTrue(securityConfig.contains(".requestMatchers(\"/api/workflows/**\").authenticated()"),
                "Workflow API triggers must require authentication");
    }

    @Test
    public void generatedProjectWithWorkflowIntegrationCompilesCleanly(@TempDir Path tempDir) throws Exception {
        DiagramDto diagram = baseOrderDiagram();
        diagram.setFlywayMigration(true);
        diagram.setGenerateTestStubs(true);
        diagram.setEnabledFeatures(Map.of("authRoles", true, "flywayMigration", true, "mockitoTests", true));
        WorkflowIntegrationSpec spec = new WorkflowIntegrationSpec();
        spec.setHasWorkflows(true);
        spec.setBackgroundJobsEnabled(true);
        spec.setUsesMail(true);
        spec.setUsesHttp(true);
        spec.setUsesScheduling(true);
        spec.setApiPaths(List.of("/api/workflows/place-order"));
        spec.setSecretWebhookPaths(List.of("/webhooks/stripe"));
        diagram.setWorkflowIntegration(spec);

        Map<String, String> files = generator().buildProjectFiles(diagram);
        Path projectDir = tempDir.resolve("order_flow");
        for (Map.Entry<String, String> entry : files.entrySet()) {
            Path filePath = projectDir.resolve(entry.getKey());
            Files.createDirectories(filePath.getParent());
            Files.writeString(filePath, entry.getValue());
        }

        ProcessBuilder pb = new ProcessBuilder("mvn", "clean", "test-compile");
        pb.directory(projectDir.toFile());
        pb.redirectErrorStream(true);
        Process proc = pb.start();
        StringBuilder out = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(proc.getInputStream()))) {
            String line;
            while ((line = reader.readLine()) != null) {
                out.append(line).append('\n');
            }
        }
        int exit = proc.waitFor();
        assertEquals(0, exit, "Generated project with WorkflowIntegrationAddon failed to compile:\n" + out);
    }
}
