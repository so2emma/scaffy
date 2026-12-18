package com.example.scaffy.service;

import java.util.UUID;

public record ProjectChangedEvent(
        String eventId,
        String type,
        UUID projectId,
        UUID ownerUserId,
        String revision,
        String source,
        String requestId
) {}
