package com.example.scaffy.mcp.transport;

import com.example.scaffy.mcp.config.McpProperties;
import com.example.scaffy.mcp.registry.McpToolRegistry;
import com.example.scaffy.mcp.security.McpCallerContext;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.modelcontextprotocol.common.McpTransportContext;
import io.modelcontextprotocol.json.McpJsonMapper;
import io.modelcontextprotocol.json.jackson2.JacksonMcpJsonMapper;
import io.modelcontextprotocol.server.McpServer;
import io.modelcontextprotocol.server.McpServerFeatures;
import io.modelcontextprotocol.server.McpSyncServer;
import io.modelcontextprotocol.server.transport.HttpServletStreamableServerTransportProvider;
import io.modelcontextprotocol.spec.McpSchema;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.web.servlet.ServletRegistrationBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.env.Environment;

import java.time.Duration;
import java.util.*;

@Slf4j
@Configuration
@ConditionalOnProperty(prefix = "scaffy.mcp", name = "enabled", havingValue = "true")
public class McpServerConfiguration {

    @Bean
    public McpJsonMapper mcpJsonMapper(ObjectMapper objectMapper) {
        return new JacksonMcpJsonMapper(objectMapper);
    }

    @Bean
    public HttpServletStreamableServerTransportProvider mcpTransportProvider(
            McpProperties properties,
            McpJsonMapper mcpJsonMapper,
            Environment environment) {
        validateConfiguration(properties, environment);

        return HttpServletStreamableServerTransportProvider.builder()
                .jsonMapper(mcpJsonMapper)
                .mcpEndpoint(properties.getEndpoint())
                .maxRequestSize(properties.getLimits().getMaxRequestBytes())
                .keepAliveInterval(Duration.ofSeconds(30))
                .securityValidator(new McpOriginSecurityValidator(properties.getAllowedOrigins()))
                .contextExtractor(request -> {
                    Object caller = request.getAttribute(McpCallerContext.TRANSPORT_CONTEXT_KEY);
                    if (caller != null) {
                        return McpTransportContext.create(Map.of(McpCallerContext.TRANSPORT_CONTEXT_KEY, caller));
                    }
                    return McpTransportContext.EMPTY;
                })
                .build();
    }

    @Bean
    public ServletRegistrationBean<HttpServletStreamableServerTransportProvider> mcpServletRegistration(
            HttpServletStreamableServerTransportProvider transportProvider,
            McpProperties properties) {
        ServletRegistrationBean<HttpServletStreamableServerTransportProvider> bean =
                new ServletRegistrationBean<>(transportProvider, properties.getEndpoint());
        bean.setName("scaffyMcpServlet");
        bean.setAsyncSupported(true);
        bean.setLoadOnStartup(1);
        return bean;
    }

    @Bean(destroyMethod = "closeGracefully")
    public McpSyncServer mcpSyncServer(
            HttpServletStreamableServerTransportProvider transportProvider,
            McpProperties properties,
            McpJsonMapper mcpJsonMapper,
            McpToolRegistry toolRegistry,
            List<McpServerFeatures.SyncResourceSpecification> resources,
            List<McpServerFeatures.SyncResourceTemplateSpecification> resourceTemplates,
            List<McpServerFeatures.SyncPromptSpecification> prompts) {

        List<McpServerFeatures.SyncToolSpecification> toolSpecs = toolRegistry.buildToolSpecifications(mcpJsonMapper);
        boolean hasResources = !resources.isEmpty() || !resourceTemplates.isEmpty();
        boolean hasPrompts = properties.getFeatures().isPromptsEnabled() && !prompts.isEmpty();

        McpSchema.ServerCapabilities.Builder capBuilder = McpSchema.ServerCapabilities.builder()
                .tools(false);
        if (hasResources) {
            capBuilder.resources(false, false);
        }
        if (hasPrompts) {
            capBuilder.prompts(false);
        }

        var spec = McpServer.sync(transportProvider)
                .serverInfo("scaffy-mcp", "1.0.0")
                .capabilities(capBuilder.build())
                .tools(toolSpecs);

        if (!resources.isEmpty()) {
            spec.resources(resources);
        }
        if (!resourceTemplates.isEmpty()) {
            spec.resourceTemplates(resourceTemplates);
        }
        if (hasPrompts) {
            spec.prompts(prompts);
        }

        McpSyncServer server = spec.build();
        log.info("Scaffy MCP server started on {} with {} tool(s), {} resource(s), {} template(s), {} prompt(s)",
                properties.getEndpoint(), toolSpecs.size(), resources.size(), resourceTemplates.size(),
                hasPrompts ? prompts.size() : 0);
        return server;
    }

    private void validateConfiguration(McpProperties properties, Environment environment) {
        if (properties.getPublicBaseUri() == null || properties.getPublicBaseUri().isBlank()) {
            throw new IllegalStateException("scaffy.mcp.public-base-uri must be configured when MCP is enabled");
        }
        String issuer = properties.getOauth().getIssuer();
        String audience = properties.getOauth().getAudience();
        if (issuer == null || issuer.isBlank() || audience == null || audience.isBlank()) {
            throw new IllegalStateException("scaffy.mcp.oauth.issuer and scaffy.mcp.oauth.audience must be configured when MCP is enabled");
        }
        boolean isProd = Arrays.stream(environment.getActiveProfiles())
                .anyMatch(p -> p.equalsIgnoreCase("prod") || p.equalsIgnoreCase("production"));
        if (isProd && (issuer.contains("example") || issuer.contains("placeholder") || issuer.contains("localhost"))) {
            throw new IllegalStateException("Placeholder or localhost OAuth issuer cannot be used in production profile");
        }
    }
}
