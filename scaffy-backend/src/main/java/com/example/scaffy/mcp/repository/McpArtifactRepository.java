package com.example.scaffy.mcp.repository;

import com.example.scaffy.mcp.model.McpArtifact;
import org.springframework.data.jpa.repository.JpaRepository;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface McpArtifactRepository extends JpaRepository<McpArtifact, UUID> {
    Optional<McpArtifact> findByOwnerUserIdAndClientIdAndIdempotencyKey(UUID ownerUserId, String clientId, String idempotencyKey);
    Optional<McpArtifact> findByIdAndOwnerUserId(UUID id, UUID ownerUserId);
    List<McpArtifact> findByStateAndExpiresAtBefore(String state, OffsetDateTime cutoff);
}
