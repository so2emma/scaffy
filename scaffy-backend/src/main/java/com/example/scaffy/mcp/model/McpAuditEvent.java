package com.example.scaffy.mcp.model;

import jakarta.persistence.*;
import lombok.*;

import java.time.OffsetDateTime;
import java.util.UUID;

@Entity
@Table(name = "mcp_audit_events")
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class McpAuditEvent {
    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(name = "request_id", nullable = false, length = 64)
    private String requestId;

    @Column(name = "occurred_at", nullable = false)
    @Builder.Default
    private OffsetDateTime occurredAt = OffsetDateTime.now();

    @Column(name = "actor_user_id")
    private UUID actorUserId;

    @Column(name = "client_id", length = 255)
    private String clientId;

    @Column(nullable = false, length = 120)
    private String action;

    @Column(name = "project_id")
    private UUID projectId;

    @Column(name = "outcome_code", nullable = false, length = 64)
    private String outcomeCode;

    @Column(name = "elapsed_ms", nullable = false)
    private long elapsedMs;

    @Column(length = 64)
    private String revision;
}
