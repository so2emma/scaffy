package com.example.scaffy.mcp.tools;

import com.example.scaffy.mcp.protocol.McpDomainException;
import com.example.scaffy.mcp.registry.McpFeatureGate;
import com.example.scaffy.mcp.registry.McpToolExecutionResult;
import com.example.scaffy.mcp.registry.McpToolHandler;
import com.example.scaffy.mcp.security.McpCallerContext;
import com.example.scaffy.mcp.service.McpArtifactService;
import com.example.scaffy.mcp.service.McpProjectQueryService;
import com.example.scaffy.mcp.service.McpRevisionHelper;
import com.example.scaffy.mcp.service.McpSourceResolver;
import com.example.scaffy.model.ValidationErrorDto;
import com.example.scaffy.service.ValidationService;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

import java.util.*;

@Component
@RequiredArgsConstructor
public class GenerateProjectTool implements McpToolHandler {

    private final McpSourceResolver sourceResolver;
    private final ValidationService validationService;
    private final McpArtifactService artifactService;
    private final McpRevisionHelper revisionHelper;
    private final ObjectMapper objectMapper;

    @Override
    public String name() { return "generate_project"; }

    @Override
    public String title() { return "Generate Project Archive"; }

    @Override
    public String description() {
        return "Generate a validated backend ZIP archive in private temporary storage and return metadata plus a browser-authenticated download URL.";
    }

    @Override
    public String requiredScope() { return "code:generate"; }

    @Override
    public McpFeatureGate featureGate() { return McpFeatureGate.GENERATION; }

    @Override
    public boolean readOnlyHint() { return false; }

    @Override
    public boolean destructiveHint() { return false; }

    @Override
    public boolean idempotentHint() { return true; }

    @Override
    public String inputSchemaJson() {
        return """
                {
                  "type": "object",
                  "properties": {
                    "source": {
                      "type": "object",
                      "properties": {
                        "kind": { "type": "string", "enum": ["project", "template", "inline"] },
                        "projectId": { "type": "string", "format": "uuid" },
                        "revision": { "type": "string", "maxLength": 64 },
                        "templateId": { "type": "string", "maxLength": 100 },
                        "targetFramework": { "type": "string", "maxLength": 64 },
                        "diagram": { "type": "object" }
                      },
                      "required": ["kind"],
                      "additionalProperties": false
                    },
                    "idempotencyKey": { "type": "string", "minLength": 1, "maxLength": 200 },
                    "schemaOnly": { "type": "boolean" }
                  },
                  "required": ["source", "idempotencyKey"],
                  "additionalProperties": false
                }
                """;
    }

    @Override
    @SuppressWarnings("unchecked")
    public McpToolExecutionResult execute(McpCallerContext caller, Map<String, Object> arguments) {
        Map<String, Object> sourceMap = (Map<String, Object>) arguments.get("source");
        String idempotencyKey = String.valueOf(arguments.get("idempotencyKey")).trim();
        boolean schemaOnly = Boolean.TRUE.equals(arguments.get("schemaOnly"));

        McpSourceResolver.ResolvedSource resolved = sourceResolver.resolve(caller, sourceMap, schemaOnly);
        List<ValidationErrorDto> errors = validationService.validate(resolved.diagram());
        if (!errors.isEmpty()) {
            throw McpDomainException.invalidDesign(
                    "Schema validation failed with " + errors.size() + " error(s): " + errors.get(0).getMessage(),
                    errors.get(0).getProperty());
        }

        String requestHash = computeRequestHash(sourceMap, schemaOnly);
        McpArtifactService.ArtifactCreationResult created = artifactService.generateOrReuse(
                caller, idempotencyKey, requestHash, resolved.projectId(), resolved.revision(), resolved.diagram());

        var art = created.artifact();
        List<String> boundedPaths = created.filePaths().size() > 200
                ? created.filePaths().subList(0, 200)
                : created.filePaths();

        Map<String, Object> data = new LinkedHashMap<>();
        data.put("artifactId", art.getId().toString());
        data.put("filename", art.getFilename());
        data.put("downloadUrl", artifactService.buildDownloadUrl(art.getId()));
        data.put("expiresAt", McpProjectQueryService.formatIso(art.getExpiresAt()));
        data.put("sha256", art.getSha256());
        data.put("bytes", art.getByteCount());
        data.put("fileCount", art.getFileCount());
        data.put("reused", created.reused());
        data.put("files", boundedPaths);
        if (resolved.revision() != null) {
            data.put("revision", resolved.revision());
        }

        return McpToolExecutionResult.of(
                (created.reused() ? "Reused" : "Generated") + " archive '" + art.getFilename()
                        + "' (" + art.getFileCount() + " files, " + art.getByteCount() + " bytes).",
                data,
                resolved.revision(),
                resolved.warnings(),
                resolved.projectId()
        );
    }

    private String computeRequestHash(Map<String, Object> sourceMap, boolean schemaOnly) {
        try {
            String canonical = objectMapper.writeValueAsString(sourceMap) + "|schemaOnly=" + schemaOnly;
            return revisionHelper.sha256Hex(canonical);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }
}
