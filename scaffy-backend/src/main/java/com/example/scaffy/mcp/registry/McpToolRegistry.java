package com.example.scaffy.mcp.registry;

import com.example.scaffy.mcp.config.McpProperties;
import com.example.scaffy.mcp.protocol.McpDomainException;
import com.example.scaffy.mcp.protocol.McpResultBuilder;
import com.example.scaffy.mcp.security.McpCallerContext;
import com.example.scaffy.mcp.service.McpAuditService;
import com.example.scaffy.mcp.service.McpMetrics;
import com.example.scaffy.mcp.service.McpPolicyService;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.modelcontextprotocol.json.McpJsonMapper;
import io.modelcontextprotocol.json.schema.JsonSchemaValidator;
import io.modelcontextprotocol.json.schema.jackson2.DefaultJsonSchemaValidator;
import io.modelcontextprotocol.server.McpServerFeatures;
import io.modelcontextprotocol.spec.McpSchema;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

import java.util.*;

@Slf4j
@Component
public class McpToolRegistry {

    private final McpProperties properties;
    private final McpPolicyService policyService;
    private final McpAuditService auditService;
    private final McpMetrics metrics;
    private final ObjectMapper objectMapper;
    private final DefaultJsonSchemaValidator schemaValidator;
    private final Map<String, McpToolHandler> handlersByName;
    private final Map<String, Map<String, Object>> parsedSchemasByName;

    public McpToolRegistry(
            List<McpToolHandler> handlers,
            McpProperties properties,
            McpPolicyService policyService,
            McpAuditService auditService,
            McpMetrics metrics,
            ObjectMapper objectMapper) {
        this.properties = properties;
        this.policyService = policyService;
        this.auditService = auditService;
        this.metrics = metrics;
        this.objectMapper = objectMapper;
        this.schemaValidator = new DefaultJsonSchemaValidator(objectMapper);

        Map<String, McpToolHandler> map = new TreeMap<>();
        Map<String, Map<String, Object>> schemas = new HashMap<>();
        for (McpToolHandler handler : handlers) {
            String name = handler.name();
            if (name == null || name.isBlank()) {
                throw new IllegalStateException("MCP tool handler has blank name: " + handler.getClass().getName());
            }
            if (map.containsKey(name)) {
                throw new IllegalStateException("Duplicate MCP tool registration: " + name);
            }
            map.put(name, handler);
            try {
                Map<String, Object> schemaMap = objectMapper.readValue(
                        handler.inputSchemaJson(), new TypeReference<>() {});
                schemas.put(name, schemaMap);
            } catch (Exception e) {
                throw new IllegalStateException("Invalid JSON schema for MCP tool '" + name + "'", e);
            }
        }
        this.handlersByName = Collections.unmodifiableMap(map);
        this.parsedSchemasByName = Collections.unmodifiableMap(schemas);
    }

    public List<McpToolHandler> getEnabledHandlers() {
        return handlersByName.values().stream()
                .filter(h -> h.featureGate().isEnabled(properties))
                .toList();
    }

    public List<McpToolHandler> getAllHandlers() {
        return List.copyOf(handlersByName.values());
    }

    public List<McpServerFeatures.SyncToolSpecification> buildToolSpecifications(McpJsonMapper jsonMapper) {
        List<McpServerFeatures.SyncToolSpecification> specs = new ArrayList<>();
        for (McpToolHandler handler : getEnabledHandlers()) {
            McpSchema.ToolAnnotations annotations = new McpSchema.ToolAnnotations(
                    handler.title(),
                    handler.readOnlyHint(),
                    handler.destructiveHint(),
                    handler.idempotentHint(),
                    false,
                    false
            );
            McpSchema.Tool tool = McpSchema.Tool.builder()
                    .name(handler.name())
                    .title(handler.title())
                    .description(handler.description())
                    .inputSchema(jsonMapper, handler.inputSchemaJson())
                    .annotations(annotations)
                    .build();

            McpServerFeatures.SyncToolSpecification spec = new McpServerFeatures.SyncToolSpecification(
                    tool,
                    (exchange, request) -> invoke(handler, exchange.transportContext().get(McpCallerContext.TRANSPORT_CONTEXT_KEY), request)
            );
            specs.add(spec);
        }
        return specs;
    }

    public McpSchema.CallToolResult invoke(
            McpToolHandler handler,
            Object rawCaller,
            McpSchema.CallToolRequest request) {
        long startNanos = System.nanoTime();
        McpCallerContext caller = rawCaller instanceof McpCallerContext c ? c : null;
        String requestId = caller != null ? caller.requestId() : "req-" + UUID.randomUUID().toString().substring(0, 8);
        String action = "tool:" + handler.name();

        try {
            if (!handler.featureGate().isEnabled(properties)) {
                throw McpDomainException.unsupportedFeature(
                        "Tool '" + handler.name() + "' is disabled by server configuration.", null);
            }
            policyService.requireScope(caller, handler.requiredScope());

            Map<String, Object> args = request != null && request.arguments() != null
                    ? request.arguments()
                    : Map.of();

            Map<String, Object> schema = parsedSchemasByName.get(handler.name());
            if (schema != null) {
                JsonSchemaValidator.ValidationResponse validation = schemaValidator.validate(schema, args);
                if (!validation.valid()) {
                    throw McpDomainException.invalidDesign(
                            "Invalid arguments for '" + handler.name() + "': " + validation.errorMessage(),
                            null);
                }
            }

            McpToolExecutionResult result = handler.execute(caller, args);
            long elapsedMs = (System.nanoTime() - startNanos) / 1_000_000L;
            auditService.record(caller, action, result.auditedProjectId(), "OK", elapsedMs, result.revision());
            metrics.recordOperation(action, "OK", elapsedMs);
            return McpResultBuilder.success(requestId, result.summary(), result.data(), result.revision(), result.warnings());

        } catch (McpDomainException ex) {
            long elapsedMs = (System.nanoTime() - startNanos) / 1_000_000L;
            auditService.record(caller, action, null, ex.getCode().name(), elapsedMs, ex.getCurrentRevision());
            metrics.recordOperation(action, ex.getCode().name(), elapsedMs);
            return McpResultBuilder.error(requestId, ex);

        } catch (Exception ex) {
            long elapsedMs = (System.nanoTime() - startNanos) / 1_000_000L;
            log.warn("Unexpected error in MCP tool {} (requestId={}): {}", handler.name(), requestId, ex.getMessage());
            auditService.record(caller, action, null, "INTERNAL_ERROR", elapsedMs, null);
            metrics.recordOperation(action, "INTERNAL_ERROR", elapsedMs);
            return McpResultBuilder.unexpectedError(requestId);
        }
    }
}
