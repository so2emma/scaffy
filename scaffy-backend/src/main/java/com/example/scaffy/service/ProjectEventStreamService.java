package com.example.scaffy.service;

import com.example.scaffy.mcp.config.McpProperties;
import jakarta.annotation.PreDestroy;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.io.IOException;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;

/**
 * Project-scoped SSE event hub. Publishes small change notifications ONLY after DB commit.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class ProjectEventStreamService {

    private static final long SSE_TIMEOUT_MS = 10 * 60 * 1000L; // 10 minutes

    private final McpProperties mcpProperties;
    private final ConcurrentHashMap<UUID, CopyOnWriteArrayList<SseEmitter>> emittersByProject = new ConcurrentHashMap<>();

    public SseEmitter subscribe(UUID projectId) {
        SseEmitter emitter = new SseEmitter(SSE_TIMEOUT_MS);
        emittersByProject.computeIfAbsent(projectId, k -> new CopyOnWriteArrayList<>()).add(emitter);

        Runnable cleanup = () -> removeEmitter(projectId, emitter);
        emitter.onCompletion(cleanup);
        emitter.onTimeout(cleanup);
        emitter.onError(e -> cleanup.run());

        try {
            emitter.send(SseEmitter.event()
                    .name("connected")
                    .data(Map.of("projectId", projectId.toString())));
        } catch (IOException e) {
            cleanup.run();
        }
        return emitter;
    }

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
    public void onProjectChanged(ProjectChangedEvent event) {
        if (!mcpProperties.getFeatures().isSseEnabled()) {
            return;
        }
        List<SseEmitter> list = emittersByProject.get(event.projectId());
        if (list == null || list.isEmpty()) {
            return;
        }

        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("eventId", event.eventId());
        payload.put("type", event.type());
        payload.put("projectId", event.projectId().toString());
        payload.put("revision", event.revision());
        payload.put("source", event.source());
        if (event.requestId() != null) {
            payload.put("requestId", event.requestId());
        }

        for (SseEmitter emitter : list) {
            try {
                emitter.send(SseEmitter.event()
                        .id(event.eventId())
                        .name("project_changed")
                        .data(payload));
            } catch (Exception ex) {
                removeEmitter(event.projectId(), emitter);
            }
        }
    }

    private void removeEmitter(UUID projectId, SseEmitter emitter) {
        CopyOnWriteArrayList<SseEmitter> list = emittersByProject.get(projectId);
        if (list != null) {
            list.remove(emitter);
            if (list.isEmpty()) {
                emittersByProject.remove(projectId, list);
            }
        }
    }

    @PreDestroy
    public void shutdown() {
        emittersByProject.values().forEach(list -> list.forEach(SseEmitter::complete));
        emittersByProject.clear();
    }
}
