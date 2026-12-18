package com.example.scaffy.mcp.service;

import com.example.scaffy.mcp.protocol.McpDomainException;
import com.example.scaffy.mcp.security.McpCallerContext;
import com.example.scaffy.model.Project;
import com.example.scaffy.repository.ProjectRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

import java.util.UUID;

@Service
@RequiredArgsConstructor
public class McpPolicyService {

    private final ProjectRepository projectRepository;

    public void requireAuthenticated(McpCallerContext caller) {
        if (caller == null || caller.userId() == null) {
            throw McpDomainException.forbidden("Authentication required.");
        }
    }

    public void requireScope(McpCallerContext caller, String scope) {
        requireAuthenticated(caller);
        if (scope != null && !scope.isBlank() && !caller.hasScope(scope)) {
            throw McpDomainException.forbidden("Insufficient scope: required '" + scope + "'.");
        }
    }

    /**
     * Authorizes access to a project owned by the caller.
     * Foreign and missing projects return identical NOT_FOUND errors to prevent existence disclosure.
     */
    public Project requireOwnedProject(McpCallerContext caller, UUID projectId, String requiredScope) {
        requireScope(caller, requiredScope);
        if (projectId == null) {
            throw McpDomainException.notFound("Project not found.");
        }
        return projectRepository.findByIdAndUserId(projectId, caller.userId())
                .orElseThrow(() -> McpDomainException.notFound("Project not found."));
    }
}
