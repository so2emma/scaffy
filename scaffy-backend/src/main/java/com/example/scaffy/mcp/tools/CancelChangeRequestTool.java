package com.example.scaffy.mcp.tools;

import com.example.scaffy.mcp.model.McpChangeRequest;
import com.example.scaffy.mcp.protocol.McpDomainException;
import com.example.scaffy.mcp.registry.McpFeatureGate;
import com.example.scaffy.mcp.registry.McpToolExecutionResult;
import com.example.scaffy.mcp.registry.McpToolHandler;
import com.example.scaffy.mcp.security.McpCallerContext;
import com.example.scaffy.mcp.service.McpProposalService;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;
import java.util.UUID;

@Component
@RequiredArgsConstructor
public class CancelChangeRequestTool implements McpToolHandler {

    private final McpProposalService proposalService;

    @Override
    public String name() { return "cancel_change_request"; }

    @Override
    public String title() { return "Cancel Change Request"; }

    @Override
    public String description() {
        return "Cancel a pending change request owned by the caller, transitioning it to terminal status CANCELLED.";
    }

    @Override
    public String requiredScope() { return "proposals:cancel"; }

    @Override
    public McpFeatureGate featureGate() { return McpFeatureGate.PROPOSALS; }

    @Override
    public boolean readOnlyHint() { return false; }

    @Override
    public boolean idempotentHint() { return true; }

    @Override
    public String inputSchemaJson() {
        return """
                {
                  "type": "object",
                  "properties": {
                    "requestId": { "type": "string", "format": "uuid" }
                  },
                  "required": ["requestId"],
                  "additionalProperties": false
                }
                """;
    }

    @Override
    public McpToolExecutionResult execute(McpCallerContext caller, Map<String, Object> arguments) {
        UUID requestId;
        try {
            requestId = UUID.fromString(String.valueOf(arguments.get("requestId")));
        } catch (Exception e) {
            throw McpDomainException.invalidDesign("Invalid requestId UUID.", "requestId");
        }
        McpChangeRequest cancelled = proposalService.cancelByCaller(caller, requestId);
        return McpToolExecutionResult.of(
                "Change request " + cancelled.getId() + " cancelled.",
                proposalService.toResponseMap(cancelled),
                cancelled.getBaseRevision(),
                List.of(),
                cancelled.getTargetProjectId()
        );
    }
}
