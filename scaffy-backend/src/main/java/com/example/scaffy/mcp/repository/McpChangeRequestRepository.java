package com.example.scaffy.mcp.repository;

import com.example.scaffy.mcp.model.McpChangeRequest;
import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface McpChangeRequestRepository extends JpaRepository<McpChangeRequest, UUID> {
    Optional<McpChangeRequest> findByOwnerUserIdAndClientIdAndIdempotencyKey(
            UUID ownerUserId, String clientId, String idempotencyKey);

    Optional<McpChangeRequest> findByIdAndOwnerUserId(UUID id, UUID ownerUserId);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT r FROM McpChangeRequest r WHERE r.id = :id AND r.ownerUserId = :ownerUserId")
    Optional<McpChangeRequest> findByIdAndOwnerUserIdForUpdate(
            @Param("id") UUID id, @Param("ownerUserId") UUID ownerUserId);

    List<McpChangeRequest> findByOwnerUserIdOrderByCreatedAtDesc(UUID ownerUserId);

    List<McpChangeRequest> findByOwnerUserIdAndStatusOrderByCreatedAtDesc(UUID ownerUserId, String status);
}
