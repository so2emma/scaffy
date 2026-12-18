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
public class GetChangeRequestTool implements McpToolHandler {

    private final McpProposalService proposalService;

    @Override
    public String name() { return "get_change_request"; }

    @Override
    public String title() { return "Get Change Request Status"; }

    @Override
    public String description() {
        return "Retrieve the current status, impact diff, reviewUrl, expiry, and applied result for an owned MCP change proposal.";
    }

    @Override
    public String requiredScope() { return "proposals:read"; }

    @Override
    public McpFeatureGate featureGate() { return McpFeatureGate.PROPOSALS; }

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
        McpChangeRequest req = proposalService.getOwnedRequest(caller.userId(), requestId);
        return McpToolExecutionResult.of(
                "Change request " + req.getId() + " is " + req.getStatus() + ".",
                proposalService.toResponseMap(req),
                req.getResultRevision() != null ? req.getResultRevision() : req.getBaseRevision(),
                List.of(),
                req.getResultProjectId() != null ? req.getResultProjectId() : req.getTargetProjectId()
        );
    }
}
