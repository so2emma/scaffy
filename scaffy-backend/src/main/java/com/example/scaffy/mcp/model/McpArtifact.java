package com.example.scaffy.mcp.model;

import jakarta.persistence.*;
import lombok.*;

import java.time.OffsetDateTime;
import java.util.UUID;

@Entity
@Table(name = "mcp_artifacts", uniqueConstraints = {
        @UniqueConstraint(columnNames = {"owner_user_id", "client_id", "idempotency_key"})
})
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class McpArtifact {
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

    @Column(name = "project_id")
    private UUID projectId;

    @Column(name = "source_revision", length = 64)
    private String sourceRevision;

    @Column(nullable = false, length = 255)
    private String filename;

    @Column(name = "storage_path", nullable = false, length = 500)
    private String storagePath;

    @Column(nullable = false, length = 64)
    private String sha256;

    @Column(name = "byte_count", nullable = false)
    private long byteCount;

    @Column(name = "file_count", nullable = false)
    private int fileCount;

    @Column(nullable = false, length = 32)
    @Builder.Default
    private String state = "READY";

    @Column(name = "created_at", nullable = false)
    @Builder.Default
    private OffsetDateTime createdAt = OffsetDateTime.now();

    @Column(name = "expires_at", nullable = false)
    private OffsetDateTime expiresAt;
}
