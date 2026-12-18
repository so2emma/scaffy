package com.example.scaffy.mcp;

import com.example.scaffy.mcp.model.McpArtifact;
import com.example.scaffy.mcp.repository.McpArtifactRepository;
import com.example.scaffy.mcp.service.McpArtifactService;
import com.example.scaffy.mcp.service.McpIdentityService;
import com.example.scaffy.mcp.service.McpRevisionHelper;
import com.example.scaffy.model.FrameworkDescriptor;
import com.example.scaffy.model.User;
import com.example.scaffy.repository.UserRepository;
import com.example.scaffy.security.JwtUtil;
import com.example.scaffy.service.CodeGeneratorService;
import io.modelcontextprotocol.client.McpClient;
import io.modelcontextprotocol.client.McpSyncClient;
import io.modelcontextprotocol.client.transport.HttpClientStreamableHttpTransport;
import io.modelcontextprotocol.spec.McpSchema;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.annotation.Import;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.TestPropertySource;

import java.io.ByteArrayInputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.OffsetDateTime;
import java.util.*;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@Import(McpTestOAuthConfig.class)
@TestPropertySource(properties = {
        "scaffy.mcp.enabled=true",
        "scaffy.mcp.public-base-uri=http://127.0.0.1",
        "scaffy.mcp.oauth.issuer=" + McpTestOAuthConfig.TEST_ISSUER,
        "scaffy.mcp.oauth.audience=" + McpTestOAuthConfig.TEST_AUDIENCE
})
class McpGenerationIntegrationTest {

    @LocalServerPort
    private int port;

    @Autowired private UserRepository userRepository;
    @Autowired private PasswordEncoder passwordEncoder;
    @Autowired private McpIdentityService identityService;
    @Autowired private CodeGeneratorService codeGeneratorService;
    @Autowired private McpArtifactRepository artifactRepository;
    @Autowired private McpArtifactService artifactService;
    @Autowired private McpRevisionHelper revisionHelper;
    @Autowired private JwtUtil browserJwtUtil;

    private User ownerA;
    private User ownerB;
    private String tokenA;
    private String cookieA;
    private String cookieB;

    private static final List<String> M2_SCOPES = List.of(
            "catalogue:read", "projects:read", "services:read",
            "schema:validate", "code:preview", "code:generate"
    );

    @BeforeEach
    void setUp() {
        String s = UUID.randomUUID().toString().substring(0, 8);
        ownerA = userRepository.save(User.builder()
                .email("m2-a-" + s + "@test.local").username("m2_a_" + s)
                .password(passwordEncoder.encode("Secret123!")).role("USER").build());
        ownerB = userRepository.save(User.builder()
                .email("m2-b-" + s + "@test.local").username("m2_b_" + s)
                .password(passwordEncoder.encode("Secret123!")).role("USER").build());
        identityService.linkIdentity(ownerA.getId(), McpTestOAuthConfig.TEST_ISSUER, "sub-m2-a-" + s);
        tokenA = McpTestOAuthConfig.mintToken("sub-m2-a-" + s, "client-m2", M2_SCOPES);
        cookieA = browserJwtUtil.generateToken(ownerA.getEmail());
        cookieB = browserJwtUtil.generateToken(ownerB.getEmail());
    }

    private McpSyncClient connect() {
        HttpClientStreamableHttpTransport transport = HttpClientStreamableHttpTransport
                .builder("http://127.0.0.1:" + port)
                .endpoint("/mcp")
                .customizeRequest(req -> req.header("Authorization", "Bearer " + tokenA))
                .build();
        McpSyncClient client = McpClient.sync(transport).build();
        client.initialize();
        return client;
    }

    @Test
    @SuppressWarnings("unchecked")
    void hotelBooking_validatePreviewGenerateDownload_idempotencyAndIsolation() throws Exception {
        try (McpSyncClient client = connect()) {
            Map<String, Object> source = Map.of(
                    "kind", "template",
                    "templateId", "hotel-booking",
                    "targetFramework", "SPRING_BOOT"
            );

            // 1. Validate
            McpSchema.CallToolResult valRes = client.callTool(
                    new McpSchema.CallToolRequest("validate_schema", Map.of("source", source)));
            assertThat(valRes.isError()).isFalse();
            Map<String, Object> valData = (Map<String, Object>) ((Map<String, Object>) valRes.structuredContent()).get("data");
            assertThat(valData.get("valid")).isEqualTo(true);

            // 2. Preview manifest + BookingServiceImpl.java
            McpSchema.CallToolResult manRes = client.callTool(
                    new McpSchema.CallToolRequest("preview_code", Map.of("source", source, "mode", "manifest")));
            assertThat(manRes.isError()).isFalse();
            Map<String, Object> manData = (Map<String, Object>) ((Map<String, Object>) manRes.structuredContent()).get("data");
            List<Map<String, Object>> files = (List<Map<String, Object>>) manData.get("files");
            String bookingSvcPath = files.stream()
                    .map(f -> (String) f.get("path"))
                    .filter(p -> p.endsWith("BookingServiceImpl.java"))
                    .findFirst().orElseThrow();

            McpSchema.CallToolResult fileRes = client.callTool(
                    new McpSchema.CallToolRequest("preview_code", Map.of(
                            "source", source, "mode", "file", "path", bookingSvcPath, "offset", 0)));
            assertThat(fileRes.isError()).isFalse();
            Map<String, Object> fileData = (Map<String, Object>) ((Map<String, Object>) fileRes.structuredContent()).get("data");
            assertThat((String) fileData.get("content")).contains("class BookingServiceImpl");

            // Missing file -> NOT_FOUND
            McpSchema.CallToolResult missingFile = client.callTool(
                    new McpSchema.CallToolRequest("preview_code", Map.of(
                            "source", source, "mode", "file", "path", "does/not/exist.java")));
            assertThat(missingFile.isError()).isTrue();

            // 3. Generate + idempotency reuse + idempotency conflict
            String key = "hotel-" + UUID.randomUUID();
            McpSchema.CallToolResult gen1 = client.callTool(
                    new McpSchema.CallToolRequest("generate_project", Map.of("source", source, "idempotencyKey", key)));
            assertThat(gen1.isError()).isFalse();
            Map<String, Object> gen1Data = (Map<String, Object>) ((Map<String, Object>) gen1.structuredContent()).get("data");
            String artifactId = (String) gen1Data.get("artifactId");
            String expectedSha = (String) gen1Data.get("sha256");
            assertThat(gen1Data.get("reused")).isEqualTo(false);
            assertThat((String) gen1Data.get("downloadUrl")).doesNotContain(tokenA);

            // Identical retry -> reused
            McpSchema.CallToolResult gen2 = client.callTool(
                    new McpSchema.CallToolRequest("generate_project", Map.of("source", source, "idempotencyKey", key)));
            Map<String, Object> gen2Data = (Map<String, Object>) ((Map<String, Object>) gen2.structuredContent()).get("data");
            assertThat(gen2Data.get("artifactId")).isEqualTo(artifactId);
            assertThat(gen2Data.get("reused")).isEqualTo(true);

            // Different args with same key -> IDEMPOTENCY_CONFLICT
            McpSchema.CallToolResult conflict = client.callTool(
                    new McpSchema.CallToolRequest("generate_project", Map.of(
                            "source", Map.of("kind", "template", "templateId", "cms", "targetFramework", "SPRING_BOOT"),
                            "idempotencyKey", key)));
            assertThat(conflict.isError()).isTrue();
            Map<String, Object> conflictErr = (Map<String, Object>) ((Map<String, Object>) conflict.structuredContent()).get("error");
            assertThat(conflictErr.get("code")).isEqualTo("IDEMPOTENCY_CONFLICT");

            // 4. Download via browser session cookie (owner A succeeds, owner B gets 404)
            HttpClient http = HttpClient.newHttpClient();
            URI dlUri = URI.create("http://127.0.0.1:" + port + "/api/mcp/artifacts/" + artifactId + "/download");
            HttpResponse<byte[]> dlA = http.send(
                    HttpRequest.newBuilder(dlUri).header("Cookie", "scaffy_token=" + cookieA).GET().build(),
                    HttpResponse.BodyHandlers.ofByteArray());
            assertThat(dlA.statusCode()).isEqualTo(200);
            assertThat(revisionHelper.sha256Hex(dlA.body())).isEqualTo(expectedSha);

            // Verify ZIP integrity and safe relative paths
            Set<String> zipPaths = new HashSet<>();
            try (ZipInputStream zis = new ZipInputStream(new ByteArrayInputStream(dlA.body()))) {
                ZipEntry e;
                while ((e = zis.getNextEntry()) != null) {
                    assertThat(e.getName()).doesNotContain("..").doesNotStartWith("/");
                    if (!e.isDirectory()) {
                        assertThat(zipPaths.add(e.getName())).isTrue();
                    }
                }
            }
            assertThat(zipPaths).anyMatch(p -> p.endsWith("BookingServiceImpl.java"));

            // Owner B cannot download Owner A's artifact
            HttpResponse<String> dlB = http.send(
                    HttpRequest.newBuilder(dlUri).header("Cookie", "scaffy_token=" + cookieB).GET().build(),
                    HttpResponse.BodyHandlers.ofString());
            assertThat(dlB.statusCode()).isEqualTo(404);

            // 5. Expiry cleanup -> 410 GONE
            McpArtifact art = artifactRepository.findById(UUID.fromString(artifactId)).orElseThrow();
            art.setExpiresAt(OffsetDateTime.now().minusMinutes(1));
            artifactRepository.save(art);
            assertThat(artifactService.purgeExpiredArtifacts()).isGreaterThanOrEqualTo(1);

            HttpResponse<String> dlExpired = http.send(
                    HttpRequest.newBuilder(dlUri).header("Cookie", "scaffy_token=" + cookieA).GET().build(),
                    HttpResponse.BodyHandlers.ofString());
            assertThat(dlExpired.statusCode()).isEqualTo(410);
        }
    }

    @Test
    @SuppressWarnings("unchecked")
    void m2Matrix_allAdvertisedFrameworks_previewAndGenerateValidZip() {
        Map<String, Object> minimalDiagram = Map.of(
                "projectName", "matrix-app",
                "basePackage", "com.example.matrix",
                "entities", List.of(Map.of(
                        "name", "Widget",
                        "attributes", List.of(
                                Map.of("name", "id", "type", "Long", "primaryKey", true, "nullable", false),
                                Map.of("name", "label", "type", "String", "primaryKey", false, "nullable", false)
                        )
                )),
                "relationships", List.of()
        );

        try (McpSyncClient client = connect()) {
            for (FrameworkDescriptor fw : codeGeneratorService.getAvailableFrameworks()) {
                Map<String, Object> diagram = new LinkedHashMap<>(minimalDiagram);
                diagram.put("targetFramework", fw.frameworkId());
                Map<String, Object> source = Map.of("kind", "inline", "diagram", diagram);

                McpSchema.CallToolResult prev = client.callTool(
                        new McpSchema.CallToolRequest("preview_code", Map.of("source", source, "mode", "manifest")));
                assertThat(prev.isError()).as("Preview failed for %s", fw.frameworkId()).isFalse();

                McpSchema.CallToolResult gen = client.callTool(
                        new McpSchema.CallToolRequest("generate_project", Map.of(
                                "source", source,
                                "idempotencyKey", "matrix-" + fw.frameworkId() + "-" + UUID.randomUUID())));
                assertThat(gen.isError()).as("Generate failed for %s", fw.frameworkId()).isFalse();
                Map<String, Object> data = (Map<String, Object>) ((Map<String, Object>) gen.structuredContent()).get("data");
                assertThat(((Number) data.get("fileCount")).intValue()).isGreaterThan(0);
                assertThat(((Number) data.get("bytes")).longValue()).isGreaterThan(100L);
            }

            // Invalid inline schema -> validate_schema returns isError=false, valid=false
            Map<String, Object> invalidSource = Map.of(
                    "kind", "inline",
                    "diagram", Map.of("projectName", "bad", "basePackage", "INVALID", "entities", List.of())
            );
            McpSchema.CallToolResult valBad = client.callTool(
                    new McpSchema.CallToolRequest("validate_schema", Map.of("source", invalidSource)));
            assertThat(valBad.isError()).isFalse();
            Map<String, Object> valBadData = (Map<String, Object>) ((Map<String, Object>) valBad.structuredContent()).get("data");
            assertThat(valBadData.get("valid")).isEqualTo(false);
            assertThat((List<?>) valBadData.get("issues")).isNotEmpty();
        }
    }
}
