package com.example.scaffy.service.addon;

import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.WorkflowIntegrationSpec;
import com.example.scaffy.service.GenContext;
import com.example.scaffy.service.GeneratorAddon;
import com.example.scaffy.service.codegen.SpringServiceSupportEmitter;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Aligns backend Spring Boot scaffolding (Maven dependencies, Flyway migrations, and application
 * properties) with the visual services / workflows attached to a diagram.
 *
 * <p>Activated automatically from {@link DiagramDto#getServices()}, {@link DiagramDto#getWorkflowIntegration()},
 * or the {@code backgroundJobs} feature flag; does not add an extra manual checkbox to the UI.
 */
@Component
public class WorkflowIntegrationAddon implements GeneratorAddon {

    @Override
    public String id() {
        return "workflowIntegration";
    }

    @Override
    public boolean appliesTo(String frameworkId) {
        return "SPRING_BOOT".equals(frameworkId);
    }

    @Override
    public boolean enabled(DiagramDto diagram) {
        SpringServiceSupportEmitter.ServiceUsageSummary svc = SpringServiceSupportEmitter.analyze(diagram);
        if (svc.hasServices() && (svc.usesMail() || svc.usesBackgroundJobs() || svc.usesWebhookSecrets())) {
            return true;
        }
        WorkflowIntegrationSpec spec = diagram.getWorkflowIntegration();
        if (spec != null && spec.isHasWorkflows()) {
            return true;
        }
        return diagram.isFeatureEnabled("backgroundJobs");
    }

    @Override
    public List<String> mavenDependencies(GenContext ctx) {
        WorkflowIntegrationSpec spec = ctx.diagram().getWorkflowIntegration();
        SpringServiceSupportEmitter.ServiceUsageSummary svc = SpringServiceSupportEmitter.analyze(ctx.diagram());
        if ((spec != null && spec.isUsesMail()) || svc.usesMail()) {
            return List.of(
                    """
                    <dependency>
                        <groupId>org.springframework.boot</groupId>
                        <artifactId>spring-boot-starter-mail</artifactId>
                    </dependency>"""
            );
        }
        return List.of();
    }

    @Override
    public List<String> applicationProperties(GenContext ctx) {
        List<String> lines = new ArrayList<>();
        WorkflowIntegrationSpec spec = ctx.diagram().getWorkflowIntegration();
        SpringServiceSupportEmitter.ServiceUsageSummary svc = SpringServiceSupportEmitter.analyze(ctx.diagram());
        if ((spec != null && spec.isUsesMail()) || svc.usesMail()) {
            lines.add("");
            lines.add("# Service Email Delivery (defaults to structured log fallback until enabled with spring.mail.*)");
            lines.add("scaffy.workflows.mail.enabled=false");
            lines.add("scaffy.workflows.mail.from=noreply@example.com");
        }
        if (svc.usesWebhookSecrets() && !svc.webhookSecretsByKey().isEmpty()) {
            lines.add("");
            lines.add("# Webhook Shared Secrets (override via environment variables in production)");
            for (Map.Entry<String, String> entry : svc.webhookSecretsByKey().entrySet()) {
                String envVar = entry.getKey().replaceAll("[^A-Za-z0-9]+", "_").toUpperCase() + "_SECRET";
                lines.add("scaffy.webhooks.secrets." + entry.getKey() + "=${" + envVar + ":" + entry.getValue() + "}");
            }
        }
        return lines;
    }

    @Override
    public Map<String, String> files(GenContext ctx) throws Exception {
        Map<String, String> files = new LinkedHashMap<>();
        WorkflowIntegrationSpec spec = ctx.diagram().getWorkflowIntegration();
        SpringServiceSupportEmitter.ServiceUsageSummary svc = SpringServiceSupportEmitter.analyze(ctx.diagram());
        boolean needsJobsTable = (spec != null && spec.isBackgroundJobsEnabled())
                || svc.usesBackgroundJobs()
                || ctx.feature("backgroundJobs");

        if (ctx.feature("flywayMigration") && needsJobsTable) {
            files.put(
                    "src/main/resources/db/migration/V3__workflow_jobs.sql",
                    ctx.render("workflow/V3__workflow_jobs.sql.ftl", ctx.rootModel())
            );
        }
        return files;
    }

    @Override
    public int order() {
        return 60;
    }
}
