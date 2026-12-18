package com.example.scaffy.mcp.transport;

import com.example.scaffy.mcp.protocol.McpDomainException;
import com.example.scaffy.mcp.security.McpCallerContext;
import com.example.scaffy.mcp.service.McpAuditService;
import com.example.scaffy.mcp.service.McpPolicyService;
import com.example.scaffy.mcp.service.McpProjectQueryService;
import com.example.scaffy.mcp.service.McpRevisionHelper;
import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.Project;
import com.example.scaffy.service.CodeGeneratorService;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.modelcontextprotocol.server.McpServerFeatures;
import io.modelcontextprotocol.spec.McpSchema;
import lombok.RequiredArgsConstructor;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import java.util.*;

@Configuration
@RequiredArgsConstructor
@ConditionalOnProperty(prefix = "scaffy.mcp", name = "enabled", havingValue = "true")
public class McpReadResourcesAndPromptsConfig {

    private final CodeGeneratorService codeGeneratorService;
    private final McpProjectQueryService projectQueryService;
    private final McpRevisionHelper revisionHelper;
    private final McpPolicyService policyService;
    private final McpAuditService auditService;
    private final ObjectMapper objectMapper;

    @Bean
    public McpServerFeatures.SyncResourceSpecification frameworksResource() {
        McpSchema.Resource resource = McpSchema.Resource.builder()
                .uri("scaffy://frameworks")
                .name("frameworks")
                .title("Scaffy Supported Frameworks")
                .description("JSON catalogue of supported target frameworks and features.")
                .mimeType("application/json")
                .build();

        return new McpServerFeatures.SyncResourceSpecification(resource, (exchange, req) -> {
            long start = System.nanoTime();
            McpCallerContext caller = extractCaller(exchange.transportContext().get(McpCallerContext.TRANSPORT_CONTEXT_KEY));
            policyService.requireScope(caller, "catalogue:read");
            String json = toJson(Map.of("frameworks", codeGeneratorService.getAvailableFrameworks()));
            auditService.record(caller, "resource:scaffy://frameworks", null, "OK",
                    (System.nanoTime() - start) / 1_000_000L, null);
            return new McpSchema.ReadResourceResult(List.of(
                    new McpSchema.TextResourceContents(req.uri(), "application/json", json)
            ));
        });
    }

    @Bean
    public McpServerFeatures.SyncResourceTemplateSpecification projectOverviewResourceTemplate() {
        McpSchema.ResourceTemplate template = McpSchema.ResourceTemplate.builder()
                .uriTemplate("scaffy://projects/{projectId}")
                .name("project_overview")
                .title("Saved Project Overview")
                .description("Read-only overview and revision metadata for a saved Scaffy project.")
                .mimeType("application/json")
                .build();

        return new McpServerFeatures.SyncResourceTemplateSpecification(template, (exchange, req) -> {
            long start = System.nanoTime();
            McpCallerContext caller = extractCaller(exchange.transportContext().get(McpCallerContext.TRANSPORT_CONTEXT_KEY));
            policyService.requireScope(caller, "projects:read");
            UUID projectId = parseProjectIdFromUri(req.uri(), "scaffy://projects/", "");
            Project project = projectQueryService.getOwnedProjectReadOnly(caller.userId(), projectId);
            String rev = revisionHelper.revisionOf(project);
            Map<String, Object> body = new LinkedHashMap<>(projectQueryService.toProjectSummary(project));
            McpProjectQueryService.ParsedWorkflows wf = projectQueryService.parseWorkflowsDefensively(project);
            body.put("workflowsStatus", wf.status().name());
            if (caller.hasScope("services:read")) {
                body.put("serviceCount", wf.servicesSummary().size());
            }
            auditService.record(caller, "resource:project_overview", project.getId(), "OK",
                    (System.nanoTime() - start) / 1_000_000L, rev);
            return new McpSchema.ReadResourceResult(List.of(
                    new McpSchema.TextResourceContents(req.uri(), "application/json", toJson(body))
            ));
        });
    }

    @Bean
    public McpServerFeatures.SyncResourceTemplateSpecification projectSchemaResourceTemplate() {
        McpSchema.ResourceTemplate template = McpSchema.ResourceTemplate.builder()
                .uriTemplate("scaffy://projects/{projectId}/schema")
                .name("project_schema")
                .title("Saved Project Schema")
                .description("Read-only entity and relationship definitions for a saved Scaffy project.")
                .mimeType("application/json")
                .build();

        return new McpServerFeatures.SyncResourceTemplateSpecification(template, (exchange, req) -> {
            long start = System.nanoTime();
            McpCallerContext caller = extractCaller(exchange.transportContext().get(McpCallerContext.TRANSPORT_CONTEXT_KEY));
            policyService.requireScope(caller, "projects:read");
            UUID projectId = parseProjectIdFromUri(req.uri(), "scaffy://projects/", "/schema");
            Project project = projectQueryService.getOwnedProjectReadOnly(caller.userId(), projectId);
            String rev = revisionHelper.revisionOf(project);
            DiagramDto diagram = projectQueryService.parseDiagramSafely(project);
            Map<String, Object> body = new LinkedHashMap<>();
            body.put("projectId", project.getId().toString());
            body.put("revision", rev);
            body.put("projectName", diagram.getProjectName());
            body.put("basePackage", diagram.getBasePackage());
            body.put("targetFramework", diagram.getTargetFramework());
            body.put("entities", diagram.getEntities());
            body.put("relationships", diagram.getRelationships());
            auditService.record(caller, "resource:project_schema", project.getId(), "OK",
                    (System.nanoTime() - start) / 1_000_000L, rev);
            return new McpSchema.ReadResourceResult(List.of(
                    new McpSchema.TextResourceContents(req.uri(), "application/json", toJson(body))
            ));
        });
    }

    @Bean
    public McpServerFeatures.SyncPromptSpecification reviewSchemaPrompt() {
        McpSchema.Prompt prompt = new McpSchema.Prompt(
                "review_schema",
                "Review a saved Scaffy schema",
                "Structured read-only instructions to inspect a Scaffy project schema and report factual findings.",
                List.of(new McpSchema.PromptArgument("projectId", "UUID of the saved project", true))
        );
        return new McpServerFeatures.SyncPromptSpecification(prompt, (exchange, req) -> {
            String projectId = req.arguments() != null && req.arguments().get("projectId") != null
                    ? String.valueOf(req.arguments().get("projectId")) : "<projectId>";
            String text = "Inspect Scaffy project " + projectId + " using get_project and get_schema. "
                    + "Report only facts present in the saved schema and clearly separate verified findings from suggestions. "
                    + "Do not assume unverified runtime behaviour or perform write actions without explicit user approval.";
            return new McpSchema.GetPromptResult(
                    "Read-only schema review instructions",
                    List.of(new McpSchema.PromptMessage(McpSchema.Role.USER, new McpSchema.TextContent(text)))
            );
        });
    }

    @Bean
    public McpServerFeatures.SyncPromptSpecification explainProjectPrompt() {
        McpSchema.Prompt prompt = new McpSchema.Prompt(
                "explain_project",
                "Explain a saved Scaffy project",
                "Structured read-only instructions to summarize a Scaffy project's entities, relationships, and services.",
                List.of(new McpSchema.PromptArgument("projectId", "UUID of the saved project", true))
        );
        return new McpServerFeatures.SyncPromptSpecification(prompt, (exchange, req) -> {
            String projectId = req.arguments() != null && req.arguments().get("projectId") != null
                    ? String.valueOf(req.arguments().get("projectId")) : "<projectId>";
            String text = "Summarize Scaffy project " + projectId + " by calling get_project, get_schema, and (if authorised) list_services. "
                    + "Cite the returned revision and save timestamp. Disclose if workflows are absent, legacy, or damaged.";
            return new McpSchema.GetPromptResult(
                    "Read-only project explanation instructions",
                    List.of(new McpSchema.PromptMessage(McpSchema.Role.USER, new McpSchema.TextContent(text)))
            );
        });
    }

    private McpCallerContext extractCaller(Object raw) {
        if (raw instanceof McpCallerContext c) return c;
        throw McpDomainException.forbidden("Authentication required.");
    }

    private UUID parseProjectIdFromUri(String uri, String prefix, String suffix) {
        if (uri == null || !uri.startsWith(prefix) || (!suffix.isEmpty() && !uri.endsWith(suffix))) {
            throw McpDomainException.notFound("Project not found.");
        }
        String rawId = uri.substring(prefix.length(), uri.length() - suffix.length());
        try {
            return UUID.fromString(rawId);
        } catch (Exception e) {
            throw McpDomainException.notFound("Project not found.");
        }
    }

    private String toJson(Object obj) {
        try {
            return objectMapper.writeValueAsString(obj);
        } catch (Exception e) {
            throw new IllegalStateException("Failed to serialize MCP resource", e);
        }
    }
}
