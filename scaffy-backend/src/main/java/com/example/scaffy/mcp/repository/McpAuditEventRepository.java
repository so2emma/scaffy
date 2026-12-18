package com.example.scaffy.mcp.repository;

import com.example.scaffy.mcp.model.McpAuditEvent;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.UUID;

public interface McpAuditEventRepository extends JpaRepository<McpAuditEvent, UUID> {
    List<McpAuditEvent> findTop100ByActorUserIdOrderByOccurredAtDesc(UUID actorUserId);
    List<McpAuditEvent> findTop100ByProjectIdOrderByOccurredAtDesc(UUID projectId);
}
