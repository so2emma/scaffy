package com.example.scaffy.service.addon;

import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.WorkflowIntegrationSpec;
import com.example.scaffy.service.GenContext;
import com.example.scaffy.service.GeneratorAddon;
import org.springframework.stereotype.Component;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Aligns backend Spring Boot scaffolding (Maven dependencies, Flyway migrations, and application
 * properties) with the visual workflows attached to a diagram.
 *
 * <p>Activated automatically from {@link DiagramDto#getWorkflowIntegration()} or the
 * {@code backgroundJobs} feature flag; does not add an extra manual checkbox to the UI.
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
        WorkflowIntegrationSpec spec = diagram.getWorkflowIntegration();
        if (spec != null && spec.isHasWorkflows()) {
            return true;
        }
        return diagram.isFeatureEnabled("backgroundJobs");
    }

    @Override
    public List<String> mavenDependencies(GenContext ctx) {
        WorkflowIntegrationSpec spec = ctx.diagram().getWorkflowIntegration();
        if (spec != null && spec.isUsesMail()) {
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
        WorkflowIntegrationSpec spec = ctx.diagram().getWorkflowIntegration();
        if (spec != null && spec.isUsesMail()) {
            return List.of(
                    "",
                    "# Workflow Email Delivery (defaults to structured log fallback until enabled with spring.mail.*)",
                    "scaffy.workflows.mail.enabled=false",
                    "scaffy.workflows.mail.from=noreply@example.com"
            );
        }
        return List.of();
    }

    @Override
    public Map<String, String> files(GenContext ctx) throws Exception {
        Map<String, String> files = new LinkedHashMap<>();
        WorkflowIntegrationSpec spec = ctx.diagram().getWorkflowIntegration();
        boolean needsJobsTable = (spec != null && spec.isBackgroundJobsEnabled())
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
