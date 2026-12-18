package com.example.scaffy.mcp.service;

import com.example.scaffy.mcp.config.McpProperties;
import com.example.scaffy.mcp.model.McpArtifact;
import com.example.scaffy.mcp.protocol.McpDomainException;
import com.example.scaffy.mcp.repository.McpArtifactRepository;
import com.example.scaffy.mcp.security.McpCallerContext;
import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.repository.ProjectRepository;
import com.example.scaffy.service.CodeGeneratorService;
import jakarta.annotation.PreDestroy;
import lombok.extern.slf4j.Slf4j;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.file.*;
import java.time.OffsetDateTime;
import java.util.*;
import java.util.concurrent.*;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

@Slf4j
@Service
public class McpArtifactService {

    public record ArtifactCreationResult(
            McpArtifact artifact,
            List<String> filePaths,
            boolean reused
    ) {}

    public record DownloadableArtifact(
            String filename,
            byte[] content,
            String sha256
    ) {}

    private final McpArtifactRepository artifactRepository;
    private final ProjectRepository projectRepository;
    private final CodeGeneratorService codeGeneratorService;
    private final McpProperties properties;
    private final McpRevisionHelper revisionHelper;
    private final McpMetrics metrics;
    private final ExecutorService workerPool;

    public McpArtifactService(
            McpArtifactRepository artifactRepository,
            ProjectRepository projectRepository,
            CodeGeneratorService codeGeneratorService,
            McpProperties properties,
            McpRevisionHelper revisionHelper,
            McpMetrics metrics) {
        this.artifactRepository = artifactRepository;
        this.projectRepository = projectRepository;
        this.codeGeneratorService = codeGeneratorService;
        this.properties = properties;
        this.revisionHelper = revisionHelper;
        this.metrics = metrics;
        int threads = Math.max(1, properties.getLimits().getGenerationConcurrency());
        this.workerPool = Executors.newFixedThreadPool(threads, r -> {
            Thread t = new Thread(r, "scaffy-mcp-gen");
            t.setDaemon(true);
            return t;
        });
    }

    @PreDestroy
    public void shutdown() {
        workerPool.shutdownNow();
    }

    @Transactional
    public ArtifactCreationResult generateOrReuse(
            McpCallerContext caller,
            String idempotencyKey,
            String requestHash,
            UUID projectId,
            String revision,
            DiagramDto diagram) {

        Optional<McpArtifact> existingOpt = artifactRepository.findByOwnerUserIdAndClientIdAndIdempotencyKey(
                caller.userId(), caller.clientId(), idempotencyKey);

        if (existingOpt.isPresent()) {
            McpArtifact existing = existingOpt.get();
            if (!existing.getRequestHash().equals(requestHash)) {
                throw McpDomainException.idempotencyConflict(
                        "Idempotency key '" + idempotencyKey + "' was already used with different arguments.");
            }
            if ("READY".equals(existing.getState())
                    && existing.getExpiresAt().isAfter(OffsetDateTime.now())
                    && Files.exists(Path.of(existing.getStoragePath()))) {
                try {
                    byte[] bytes = Files.readAllBytes(Path.of(existing.getStoragePath()));
                    return new ArtifactCreationResult(existing, extractZipPaths(bytes), true);
                } catch (IOException ignored) {
                    // Fall through and regenerate if local temp file disappeared
                }
            }
            throw McpDomainException.expired(
                    "Artifact for idempotency key '" + idempotencyKey + "' has expired. Use a new idempotencyKey.");
        }

        byte[] zipBytes = runBoundedGeneration(diagram);
        List<String> paths = extractZipPaths(zipBytes);
        String sha256 = revisionHelper.sha256Hex(zipBytes);
        String safeName = sanitizeFilename(diagram.getProjectName()) + "-backend.zip";

        Path dir = Path.of(properties.getStorage().getArtifactDir());
        Path finalPath = null;
        Path tempPath = null;
        try {
            Files.createDirectories(dir);
            String fileId = UUID.randomUUID().toString();
            tempPath = dir.resolve(fileId + ".zip.tmp");
            finalPath = dir.resolve(fileId + ".zip");
            Files.write(tempPath, zipBytes, StandardOpenOption.CREATE, StandardOpenOption.TRUNCATE_EXISTING);
            Files.move(tempPath, finalPath, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        } catch (IOException e) {
            cleanupQuietly(tempPath);
            cleanupQuietly(finalPath);
            throw McpDomainException.temporarilyUnavailable("Unable to store generated artifact.");
        }

        OffsetDateTime now = OffsetDateTime.now();
        OffsetDateTime expiresAt = now.plusMinutes(properties.getLimits().getArtifactTtlMinutes());

        McpArtifact saved = artifactRepository.save(McpArtifact.builder()
                .ownerUserId(caller.userId())
                .clientId(caller.clientId())
                .idempotencyKey(idempotencyKey)
                .requestHash(requestHash)
                .projectId(projectId)
                .sourceRevision(revision)
                .filename(safeName)
                .storagePath(finalPath.toAbsolutePath().toString())
                .sha256(sha256)
                .byteCount(zipBytes.length)
                .fileCount(paths.size())
                .state("READY")
                .createdAt(now)
                .expiresAt(expiresAt)
                .build());

        return new ArtifactCreationResult(saved, paths, false);
    }

    @Transactional(readOnly = true)
    public DownloadableArtifact loadForDownload(UUID artifactId, UUID currentUserId) {
        McpArtifact artifact = artifactRepository.findByIdAndOwnerUserId(artifactId, currentUserId)
                .orElseThrow(() -> McpDomainException.notFound("Artifact not found."));

        if (!"READY".equals(artifact.getState()) || artifact.getExpiresAt().isBefore(OffsetDateTime.now())) {
            throw McpDomainException.expired("Artifact has expired.");
        }

        if (artifact.getProjectId() != null) {
            if (projectRepository.findByIdAndUserId(artifact.getProjectId(), currentUserId).isEmpty()) {
                throw McpDomainException.notFound("Associated project no longer exists.");
            }
        }

        Path path = Path.of(artifact.getStoragePath());
        if (!Files.exists(path)) {
            throw McpDomainException.expired("Artifact file is no longer available.");
        }
        try {
            byte[] content = Files.readAllBytes(path);
            return new DownloadableArtifact(artifact.getFilename(), content, artifact.getSha256());
        } catch (IOException e) {
            throw McpDomainException.temporarilyUnavailable("Failed to read artifact file.");
        }
    }

    @Scheduled(fixedDelay = 60_000L)
    @Transactional
    public int purgeExpiredArtifacts() {
        List<McpArtifact> expired = artifactRepository.findByStateAndExpiresAtBefore("READY", OffsetDateTime.now());
        int count = 0;
        for (McpArtifact art : expired) {
            cleanupQuietly(Path.of(art.getStoragePath()));
            art.setState("EXPIRED");
            artifactRepository.save(art);
            count++;
        }
        if (count > 0) {
            metrics.recordArtifactsCleaned(count);
        }
        return count;
    }

    private byte[] runBoundedGeneration(DiagramDto diagram) {
        metrics.incrementActiveGenerations();
        Future<byte[]> future = workerPool.submit(() -> codeGeneratorService.generateZip(diagram));
        try {
            return future.get(properties.getLimits().getGenerationTimeoutSeconds(), TimeUnit.SECONDS);
        } catch (TimeoutException te) {
            future.cancel(true);
            throw McpDomainException.temporarilyUnavailable("Code generation timed out.");
        } catch (InterruptedException ie) {
            future.cancel(true);
            Thread.currentThread().interrupt();
            throw McpDomainException.temporarilyUnavailable("Code generation was cancelled.");
        } catch (ExecutionException ee) {
            Throwable cause = ee.getCause();
            if (cause instanceof McpDomainException mde) throw mde;
            throw McpDomainException.temporarilyUnavailable("Code generation failed: " + (cause != null ? cause.getMessage() : "unknown error"));
        } finally {
            metrics.decrementActiveGenerations();
        }
    }

    public List<String> extractZipPaths(byte[] zipBytes) {
        List<String> paths = new ArrayList<>();
        try (ZipInputStream zis = new ZipInputStream(new ByteArrayInputStream(zipBytes))) {
            ZipEntry entry;
            while ((entry = zis.getNextEntry()) != null) {
                if (!entry.isDirectory()) {
                    paths.add(entry.getName());
                }
            }
        } catch (IOException e) {
            throw McpDomainException.temporarilyUnavailable("Generated ZIP archive could not be verified.");
        }
        Collections.sort(paths);
        return paths;
    }

    public String buildDownloadUrl(UUID artifactId) {
        String base = properties.getPublicBaseUri();
        if (base.endsWith("/")) base = base.substring(0, base.length() - 1);
        return base + "/api/mcp/artifacts/" + artifactId + "/download";
    }

    private String sanitizeFilename(String projectName) {
        if (projectName == null || projectName.isBlank()) return "scaffold";
        String cleaned = projectName.toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9._-]", "-").replaceAll("-+", "-");
        cleaned = cleaned.replaceAll("^-|-$", "");
        return cleaned.isBlank() ? "scaffold" : cleaned.substring(0, Math.min(cleaned.length(), 80));
    }

    private void cleanupQuietly(Path p) {
        if (p != null) {
            try { Files.deleteIfExists(p); } catch (IOException ignored) {}
        }
    }
}
