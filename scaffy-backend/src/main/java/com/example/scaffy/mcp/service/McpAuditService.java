package com.example.scaffy.mcp.service;

import com.example.scaffy.mcp.model.McpAuditEvent;
import com.example.scaffy.mcp.repository.McpAuditEventRepository;
import com.example.scaffy.mcp.security.McpCallerContext;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.time.OffsetDateTime;
import java.util.UUID;

@Service
@RequiredArgsConstructor
public class McpAuditService {

    private final McpAuditEventRepository auditEventRepository;

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void record(
            McpCallerContext caller,
            String action,
            UUID projectId,
            String outcomeCode,
            long elapsedMs,
            String revision) {
        McpAuditEvent event = McpAuditEvent.builder()
                .requestId(caller != null ? caller.requestId() : UUID.randomUUID().toString())
                .occurredAt(OffsetDateTime.now())
                .actorUserId(caller != null ? caller.userId() : null)
                .clientId(caller != null ? caller.clientId() : null)
                .action(action)
                .projectId(projectId)
                .outcomeCode(outcomeCode)
                .elapsedMs(Math.max(0L, elapsedMs))
                .revision(revision)
                .build();
        auditEventRepository.save(event);
    }

    @Transactional(propagation = Propagation.MANDATORY)
    public void recordInTransaction(
            String requestId,
            UUID actorUserId,
            String clientId,
            String action,
            UUID projectId,
            String outcomeCode,
            long elapsedMs,
            String revision) {
        McpAuditEvent event = McpAuditEvent.builder()
                .requestId(requestId != null ? requestId : UUID.randomUUID().toString())
                .occurredAt(OffsetDateTime.now())
                .actorUserId(actorUserId)
                .clientId(clientId)
                .action(action)
                .projectId(projectId)
                .outcomeCode(outcomeCode)
                .elapsedMs(Math.max(0L, elapsedMs))
                .revision(revision)
                .build();
        auditEventRepository.save(event);
    }
}
