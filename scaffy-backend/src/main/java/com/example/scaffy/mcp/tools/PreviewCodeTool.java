package com.example.scaffy.mcp.tools;

import com.example.scaffy.mcp.config.McpProperties;
import com.example.scaffy.mcp.protocol.McpDomainException;
import com.example.scaffy.mcp.registry.McpFeatureGate;
import com.example.scaffy.mcp.registry.McpToolExecutionResult;
import com.example.scaffy.mcp.registry.McpToolHandler;
import com.example.scaffy.mcp.security.McpCallerContext;
import com.example.scaffy.mcp.service.McpRevisionHelper;
import com.example.scaffy.mcp.service.McpSourceResolver;
import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.ValidationErrorDto;
import com.example.scaffy.service.CodeGeneratorService;
import com.example.scaffy.service.ValidationService;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

@Component
@RequiredArgsConstructor
public class PreviewCodeTool implements McpToolHandler {

    private final McpSourceResolver sourceResolver;
    private final ValidationService validationService;
    private final CodeGeneratorService codeGeneratorService;
    private final McpRevisionHelper revisionHelper;
    private final McpProperties properties;

    @Override
    public String name() { return "preview_code"; }

    @Override
    public String title() { return "Preview Generated Code"; }

    @Override
    public String description() {
        return "Preview generated file manifest (mode='manifest') or an exact UTF-8 bounded file excerpt (mode='file') without exporting a ZIP.";
    }

    @Override
    public String requiredScope() { return "code:preview"; }

    @Override
    public McpFeatureGate featureGate() { return McpFeatureGate.GENERATION; }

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
                    "mode": { "type": "string", "enum": ["manifest", "file"] },
                    "path": { "type": "string", "minLength": 1, "maxLength": 500 },
                    "offset": { "type": "integer", "minimum": 0 },
                    "schemaOnly": { "type": "boolean" }
                  },
                  "required": ["source", "mode"],
                  "additionalProperties": false
                }
                """;
    }

    @Override
    @SuppressWarnings("unchecked")
    public McpToolExecutionResult execute(McpCallerContext caller, Map<String, Object> arguments) {
        Map<String, Object> sourceMap = (Map<String, Object>) arguments.get("source");
        String mode = String.valueOf(arguments.get("mode")).trim();
        String requestedPath = arguments.get("path") != null ? String.valueOf(arguments.get("path")) : null;
        Integer offset = arguments.get("offset") instanceof Number n ? n.intValue() : null;
        boolean schemaOnly = Boolean.TRUE.equals(arguments.get("schemaOnly"));

        if ("manifest".equals(mode) && offset != null) {
            throw McpDomainException.invalidDesign("offset is only allowed in 'file' mode.", "offset");
        }
        if ("file".equals(mode) && (requestedPath == null || requestedPath.isBlank())) {
            throw McpDomainException.invalidDesign("path is required in 'file' mode.", "path");
        }

        McpSourceResolver.ResolvedSource resolved = sourceResolver.resolve(caller, sourceMap, schemaOnly);
        List<ValidationErrorDto> errors = validationService.validate(resolved.diagram());
        if (!errors.isEmpty()) {
            throw McpDomainException.invalidDesign(
                    "Schema validation failed with " + errors.size() + " error(s): " + errors.get(0).getMessage(),
                    errors.get(0).getProperty());
        }

        Map<String, String> files = loadGeneratedFiles(resolved.diagram());
        String manifestDigest = computeManifestDigest(files);

        if ("manifest".equals(mode)) {
            List<Map<String, Object>> entries = files.entrySet().stream()
                    .sorted(Map.Entry.comparingByKey())
                    .map(e -> {
                        Map<String, Object> m = new LinkedHashMap<>();
                        m.put("path", e.getKey());
                        m.put("bytes", e.getValue().getBytes(StandardCharsets.UTF_8).length);
                        return m;
                    })
                    .toList();

            Map<String, Object> data = new LinkedHashMap<>();
            data.put("mode", "manifest");
            data.put("generatorVersion", "scaffy-1.0");
            data.put("targetFramework", resolved.diagram().getTargetFramework());
            data.put("fileCount", entries.size());
            data.put("digest", manifestDigest);
            data.put("files", entries);

            return McpToolExecutionResult.of(
                    "Preview manifest contains " + entries.size() + " file(s).",
                    data,
                    resolved.revision(),
                    resolved.warnings(),
                    resolved.projectId()
            );
        }

        // File mode: exact match against authorised manifest only
        if (!files.containsKey(requestedPath)) {
            throw McpDomainException.notFound("File not found in generated manifest: " + requestedPath);
        }

        String fullContent = files.get(requestedPath);
        byte[] allBytes = fullContent.getBytes(StandardCharsets.UTF_8);
        int startOffset = offset != null ? offset : 0;
        if (startOffset > allBytes.length) {
            throw McpDomainException.invalidDesign("offset exceeds file byte length (" + allBytes.length + ").", "offset");
        }

        int maxBytes = properties.getLimits().getMaxPreviewBytes();
        int endOffset = Math.min(startOffset + maxBytes, allBytes.length);
        // Align endOffset back to a UTF-8 character boundary
        while (endOffset > startOffset && endOffset < allBytes.length && (allBytes[endOffset] & 0xC0) == 0x80) {
            endOffset--;
        }
        String slice = new String(allBytes, startOffset, endOffset - startOffset, StandardCharsets.UTF_8);
        boolean truncated = endOffset < allBytes.length;

        Map<String, Object> data = new LinkedHashMap<>();
        data.put("mode", "file");
        data.put("path", requestedPath);
        data.put("generatorVersion", "scaffy-1.0");
        data.put("digest", revisionHelper.sha256Hex(allBytes));
        data.put("offset", startOffset);
        data.put("bytesReturned", endOffset - startOffset);
        data.put("totalBytes", allBytes.length);
        data.put("truncated", truncated);
        data.put("nextOffset", truncated ? endOffset : null);
        data.put("content", slice);

        return McpToolExecutionResult.of(
                "Returned preview of '" + requestedPath + "' (" + (endOffset - startOffset) + "/" + allBytes.length + " bytes).",
                data,
                resolved.revision(),
                resolved.warnings(),
                resolved.projectId()
        );
    }

    private Map<String, String> loadGeneratedFiles(DiagramDto diagram) {
        try {
            Map<String, String> preview = codeGeneratorService.generateFullPreview(diagram);
            if (preview != null && !preview.isEmpty()) {
                return new TreeMap<>(preview);
            }
            // Fallback: inspect ZIP entries in memory without extracting to disk
            byte[] zip = codeGeneratorService.generateZip(diagram);
            Map<String, String> extracted = new TreeMap<>();
            try (ZipInputStream zis = new ZipInputStream(new ByteArrayInputStream(zip))) {
                ZipEntry entry;
                while ((entry = zis.getNextEntry()) != null) {
                    if (!entry.isDirectory()) {
                        byte[] content = zis.readAllBytes();
                        extracted.put(entry.getName(), new String(content, StandardCharsets.UTF_8));
                    }
                }
            }
            return extracted;
        } catch (McpDomainException ex) {
            throw ex;
        } catch (Exception ex) {
            throw McpDomainException.temporarilyUnavailable("Failed to render code preview: " + ex.getMessage());
        }
    }

    private String computeManifestDigest(Map<String, String> files) {
        StringBuilder sb = new StringBuilder();
        files.entrySet().stream()
                .sorted(Map.Entry.comparingByKey())
                .forEach(e -> sb.append(e.getKey()).append(":").append(revisionHelper.sha256Hex(e.getValue())).append("\n"));
        return revisionHelper.sha256Hex(sb.toString());
    }
}
