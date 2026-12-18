package com.example.scaffy.mcp.service;

import com.example.scaffy.mcp.model.McpIdentityLink;
import com.example.scaffy.mcp.repository.McpIdentityLinkRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Service
@RequiredArgsConstructor
public class McpIdentityService {

    private final McpIdentityLinkRepository identityLinkRepository;

    public Optional<UUID> resolveActiveUserId(String issuer, String subject) {
        if (issuer == null || issuer.isBlank() || subject == null || subject.isBlank()) {
            return Optional.empty();
        }
        return identityLinkRepository.findByIssuerAndSubjectAndRevokedAtIsNull(issuer, subject)
                .map(McpIdentityLink::getUserId);
    }

    @Transactional
    public McpIdentityLink linkIdentity(UUID userId, String issuer, String subject) {
        Optional<McpIdentityLink> existing = identityLinkRepository.findByIssuerAndSubject(issuer, subject);
        if (existing.isPresent()) {
            McpIdentityLink link = existing.get();
            if (!link.getUserId().equals(userId)) {
                throw new IllegalStateException("External identity is already linked to another account");
            }
            link.setRevokedAt(null);
            return identityLinkRepository.save(link);
        }
        return identityLinkRepository.save(McpIdentityLink.builder()
                .issuer(issuer)
                .subject(subject)
                .userId(userId)
                .createdAt(OffsetDateTime.now())
                .build());
    }

    public List<McpIdentityLink> listLinksForUser(UUID userId) {
        return identityLinkRepository.findByUserIdOrderByCreatedAtDesc(userId);
    }

    @Transactional
    public boolean revokeLink(UUID userId, UUID linkId) {
        return identityLinkRepository.findByIdAndUserId(linkId, userId)
                .map(link -> {
                    link.setRevokedAt(OffsetDateTime.now());
                    identityLinkRepository.save(link);
                    return true;
                })
                .orElse(false);
    }
}
