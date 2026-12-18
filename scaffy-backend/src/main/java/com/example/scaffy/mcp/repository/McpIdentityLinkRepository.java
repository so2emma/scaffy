package com.example.scaffy.mcp.repository;

import com.example.scaffy.mcp.model.McpIdentityLink;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface McpIdentityLinkRepository extends JpaRepository<McpIdentityLink, UUID> {
    Optional<McpIdentityLink> findByIssuerAndSubjectAndRevokedAtIsNull(String issuer, String subject);
    Optional<McpIdentityLink> findByIssuerAndSubject(String issuer, String subject);
    List<McpIdentityLink> findByUserIdOrderByCreatedAtDesc(UUID userId);
    Optional<McpIdentityLink> findByIdAndUserId(UUID id, UUID userId);
}
