package com.example.scaffy.mcp;

import com.example.scaffy.mcp.model.McpIdentityLink;
import com.example.scaffy.mcp.repository.McpAuditEventRepository;
import com.example.scaffy.mcp.service.McpIdentityService;
import com.example.scaffy.model.User;
import com.example.scaffy.repository.UserRepository;
import com.example.scaffy.security.JwtUtil;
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

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@Import(McpTestOAuthConfig.class)
@TestPropertySource(properties = {
        "scaffy.mcp.enabled=true",
        "scaffy.mcp.public-base-uri=https://scaffy.test.local",
        "scaffy.mcp.oauth.issuer=" + McpTestOAuthConfig.TEST_ISSUER,
        "scaffy.mcp.oauth.audience=" + McpTestOAuthConfig.TEST_AUDIENCE,
        "scaffy.mcp.allowed-origins[0]=http://localhost:3000"
})
class McpTransportAndAuthIntegrationTest {

    @LocalServerPort
    private int port;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private PasswordEncoder passwordEncoder;

    @Autowired
    private McpIdentityService identityService;

    @Autowired
    private McpAuditEventRepository auditEventRepository;

    @Autowired
    private JwtUtil browserJwtUtil;

    private User userA;
    private String subA;
    private McpIdentityLink linkA;

    @BeforeEach
    void setUp() {
        String suffix = UUID.randomUUID().toString().substring(0, 8);
        userA = userRepository.save(User.builder()
                .email("mcp-a-" + suffix + "@test.local")
                .username("mcp_a_" + suffix)
                .password(passwordEncoder.encode("Secret123!"))
                .role("USER")
                .build());
        subA = "sub-a-" + suffix;
        linkA = identityService.linkIdentity(userA.getId(), McpTestOAuthConfig.TEST_ISSUER, subA);
    }

    private McpSyncClient newClient(String bearerToken) {
        HttpClientStreamableHttpTransport transport = HttpClientStreamableHttpTransport
                .builder("http://127.0.0.1:" + port)
                .endpoint("/mcp")
                .customizeRequest(req -> req.header("Authorization", "Bearer " + bearerToken))
                .build();
        McpSyncClient client = McpClient.sync(transport).build();
        client.initialize();
        return client;
    }

    @Test
    void protectedResourceMetadata_isPublicAndRfc9728Compliant() throws Exception {
        HttpClient http = HttpClient.newHttpClient();
        HttpResponse<String> res = http.send(
                HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/.well-known/oauth-protected-resource"))
                        .GET().build(),
                HttpResponse.BodyHandlers.ofString());

        assertThat(res.statusCode()).isEqualTo(200);
        assertThat(res.body()).contains(McpTestOAuthConfig.TEST_AUDIENCE);
        assertThat(res.body()).contains(McpTestOAuthConfig.TEST_ISSUER);
        assertThat(res.body()).contains("catalogue:read");
    }

    @Test
    void anonymousExpiredWrongAudienceAndCookieOnlyRequests_areRejectedWithChallenge() throws Exception {
        HttpClient http = HttpClient.newHttpClient();
        URI mcpUri = URI.create("http://127.0.0.1:" + port + "/mcp");
        String initBody = "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"2025-03-26\",\"capabilities\":{},\"clientInfo\":{\"name\":\"probe\",\"version\":\"1.0\"}}}";

        // 1. Anonymous
        HttpResponse<String> anon = http.send(
                HttpRequest.newBuilder(mcpUri)
                        .header("Content-Type", "application/json")
                        .header("Accept", "application/json, text/event-stream")
                        .POST(HttpRequest.BodyPublishers.ofString(initBody)).build(),
                HttpResponse.BodyHandlers.ofString());
        assertThat(anon.statusCode()).isEqualTo(401);
        assertThat(anon.headers().firstValue("WWW-Authenticate").orElse(""))
                .contains("resource_metadata=\"https://scaffy.test.local/.well-known/oauth-protected-resource\"");

        // 2. Expired token
        String expired = McpTestOAuthConfig.mintToken(
                McpTestOAuthConfig.TEST_ISSUER, McpTestOAuthConfig.TEST_AUDIENCE,
                subA, "cli-1", List.of("catalogue:read"), Instant.now().minusSeconds(120));
        HttpResponse<String> expRes = http.send(
                HttpRequest.newBuilder(mcpUri)
                        .header("Authorization", "Bearer " + expired)
                        .header("Content-Type", "application/json")
                        .POST(HttpRequest.BodyPublishers.ofString(initBody)).build(),
                HttpResponse.BodyHandlers.ofString());
        assertThat(expRes.statusCode()).isEqualTo(401);

        // 3. Wrong audience
        String wrongAud = McpTestOAuthConfig.mintToken(
                McpTestOAuthConfig.TEST_ISSUER, "https://other.service/mcp",
                subA, "cli-1", List.of("catalogue:read"), Instant.now().plusSeconds(3600));
        HttpResponse<String> audRes = http.send(
                HttpRequest.newBuilder(mcpUri)
                        .header("Authorization", "Bearer " + wrongAud)
                        .header("Content-Type", "application/json")
                        .POST(HttpRequest.BodyPublishers.ofString(initBody)).build(),
                HttpResponse.BodyHandlers.ofString());
        assertThat(audRes.statusCode()).isEqualTo(401);

        // 4. Browser cookie only must NOT authenticate /mcp
        String cookieJwt = browserJwtUtil.generateToken(userA.getEmail());
        HttpResponse<String> cookieRes = http.send(
                HttpRequest.newBuilder(mcpUri)
                        .header("Cookie", "scaffy_token=" + cookieJwt)
                        .header("Content-Type", "application/json")
                        .POST(HttpRequest.BodyPublishers.ofString(initBody)).build(),
                HttpResponse.BodyHandlers.ofString());
        assertThat(cookieRes.statusCode()).isEqualTo(401);

        // 5. Unlinked OAuth subject
        String unlinked = McpTestOAuthConfig.mintToken("unlinked-sub-" + UUID.randomUUID(), "cli-1", List.of("catalogue:read"));
        HttpResponse<String> unlinkedRes = http.send(
                HttpRequest.newBuilder(mcpUri)
                        .header("Authorization", "Bearer " + unlinked)
                        .header("Content-Type", "application/json")
                        .POST(HttpRequest.BodyPublishers.ofString(initBody)).build(),
                HttpResponse.BodyHandlers.ofString());
        assertThat(unlinkedRes.statusCode()).isEqualTo(401);
    }

    @Test
    void disallowedOrigin_isRejectedWith403() throws Exception {
        String token = McpTestOAuthConfig.mintToken(subA, "cli-1", List.of("catalogue:read"));
        HttpClient http = HttpClient.newHttpClient();
        HttpResponse<String> res = http.send(
                HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/mcp"))
                        .header("Authorization", "Bearer " + token)
                        .header("Origin", "https://evil.example")
                        .header("Content-Type", "application/json")
                        .header("Accept", "application/json, text/event-stream")
                        .POST(HttpRequest.BodyPublishers.ofString(
                                "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"2025-03-26\",\"capabilities\":{},\"clientInfo\":{\"name\":\"probe\",\"version\":\"1.0\"}}}"))
                        .build(),
                HttpResponse.BodyHandlers.ofString());
        assertThat(res.statusCode()).isEqualTo(403);
    }

    @Test
    void sdkClient_canDiscoverAndCallListFrameworks_andEnforcesScopesAndRevocation() {
        String token = McpTestOAuthConfig.mintToken(subA, "cli-test", List.of("catalogue:read"));
        try (McpSyncClient client = newClient(token)) {
            McpSchema.ListToolsResult tools = client.listTools();
            assertThat(tools.tools()).extracting(McpSchema.Tool::name).contains("list_frameworks");

            McpSchema.CallToolResult result = client.callTool(new McpSchema.CallToolRequest("list_frameworks", Map.of()));
            assertThat(result.isError()).isFalse();
            @SuppressWarnings("unchecked")
            Map<String, Object> structured = (Map<String, Object>) result.structuredContent();
            assertThat(structured.get("ok")).isEqualTo(true);
            assertThat(structured.get("requestId")).isNotNull();
            @SuppressWarnings("unchecked")
            Map<String, Object> data = (Map<String, Object>) structured.get("data");
            @SuppressWarnings("unchecked")
            List<Map<String, Object>> frameworks = (List<Map<String, Object>>) data.get("frameworks");
            assertThat(frameworks).extracting(f -> (String) f.get("id")).contains("SPRING_BOOT");

            // Audit log recorded
            var events = auditEventRepository.findTop100ByActorUserIdOrderByOccurredAtDesc(userA.getId());
            assertThat(events).anyMatch(e -> "tool:list_frameworks".equals(e.getAction()) && "OK".equals(e.getOutcomeCode()));

            // Unknown tool returns SDK error
            assertThatThrownBy(() -> client.callTool(new McpSchema.CallToolRequest("nonexistent_tool", Map.of())))
                    .isInstanceOf(Exception.class);
        }

        // Insufficient scope -> FORBIDDEN structured error (distinct from 401 auth failure)
        String noScopeToken = McpTestOAuthConfig.mintToken(subA, "cli-test", List.of("projects:read"));
        try (McpSyncClient client = newClient(noScopeToken)) {
            McpSchema.CallToolResult res = client.callTool(new McpSchema.CallToolRequest("list_frameworks", Map.of()));
            assertThat(res.isError()).isTrue();
            @SuppressWarnings("unchecked")
            Map<String, Object> structured = (Map<String, Object>) res.structuredContent();
            assertThat(structured.get("ok")).isEqualTo(false);
            @SuppressWarnings("unchecked")
            Map<String, Object> err = (Map<String, Object>) structured.get("error");
            assertThat(err.get("code")).isEqualTo("FORBIDDEN");
        }

        // Revocation takes immediate effect
        assertThat(identityService.revokeLink(userA.getId(), linkA.getId())).isTrue();
        assertThatThrownBy(() -> newClient(token)).isInstanceOf(Exception.class);
    }

    @Test
    void existingPublicScaffoldEndpoint_stillWorksAlongsideMcpChain() throws Exception {
        HttpClient http = HttpClient.newHttpClient();
        HttpResponse<String> res = http.send(
                HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/api/scaffold/frameworks"))
                        .GET().build(),
                HttpResponse.BodyHandlers.ofString());
        assertThat(res.statusCode()).isEqualTo(200);
        assertThat(res.body()).contains("SPRING_BOOT");
    }
}
