package com.example.scaffy.mcp.model;

import jakarta.persistence.*;
import lombok.*;

import java.time.OffsetDateTime;
import java.util.UUID;

@Entity
@Table(name = "mcp_change_requests", uniqueConstraints = {
        @UniqueConstraint(columnNames = {"owner_user_id", "client_id", "idempotency_key"})
})
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class McpChangeRequest {
    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    private UUID id;

    @Column(name = "owner_user_id", nullable = false)
    private UUID ownerUserId;

    @Column(name = "client_id", nullable = false, length = 255)
    private String clientId;

    @Column(name = "idempotency_key", nullable = false, length = 255)
    private String idempotencyKey;

    @Column(name = "request_hash", nullable = false, length = 64)
    private String requestHash;

    @Column(nullable = false, length = 32)
    private String kind;

    @Column(name = "target_project_id")
    private UUID targetProjectId;

    @Column(name = "base_revision", length = 64)
    private String baseRevision;

    @Column(name = "patch_schema_version", nullable = false, length = 16)
    @Builder.Default
    private String patchSchemaVersion = "1.0";

    @Column(name = "patch_json", columnDefinition = "TEXT", nullable = false)
    private String patchJson;

    @Column(name = "proposed_name", length = 255)
    private String proposedName;

    @Column(name = "proposed_framework", length = 64)
    private String proposedFramework;

    @Column(name = "proposed_diagram_json", columnDefinition = "TEXT", nullable = false)
    private String proposedDiagramJson;

    @Column(name = "proposed_workflows_json", columnDefinition = "TEXT")
    private String proposedWorkflowsJson;

    @Column(name = "proposed_snapshot_digest", nullable = false, length = 64)
    private String proposedSnapshotDigest;

    @Column(name = "impact_summary_json", columnDefinition = "TEXT", nullable = false)
    private String impactSummaryJson;

    @Column(nullable = false, length = 32)
    @Builder.Default
    private String status = "PENDING";

    @Column(name = "expires_at", nullable = false)
    private OffsetDateTime expiresAt;

    @Column(name = "created_at", nullable = false)
    @Builder.Default
    private OffsetDateTime createdAt = OffsetDateTime.now();

    @Column(name = "decided_at")
    private OffsetDateTime decidedAt;

    @Column(name = "decision_actor_id")
    private UUID decisionActorId;

    @Column(name = "result_project_id")
    private UUID resultProjectId;

    @Column(name = "result_revision", length = 64)
    private String resultRevision;
}
