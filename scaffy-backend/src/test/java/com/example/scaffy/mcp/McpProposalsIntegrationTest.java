package com.example.scaffy.mcp;

import com.example.scaffy.mcp.service.McpIdentityService;
import com.example.scaffy.model.Project;
import com.example.scaffy.model.User;
import com.example.scaffy.repository.ProjectRepository;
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
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@Import(McpTestOAuthConfig.class)
@TestPropertySource(properties = {
        "scaffy.mcp.enabled=true",
        "scaffy.mcp.public-base-uri=http://127.0.0.1",
        "scaffy.mcp.frontend-base-uri=http://localhost:3000",
        "scaffy.mcp.oauth.issuer=" + McpTestOAuthConfig.TEST_ISSUER,
        "scaffy.mcp.oauth.audience=" + McpTestOAuthConfig.TEST_AUDIENCE
})
class McpProposalsIntegrationTest {

    @LocalServerPort
    private int port;

    @Autowired private UserRepository userRepository;
    @Autowired private ProjectRepository projectRepository;
    @Autowired private PasswordEncoder passwordEncoder;
    @Autowired private McpIdentityService identityService;
    @Autowired private JwtUtil browserJwtUtil;

    private User ownerA;
    private User ownerB;
    private String tokenA;
    private String cookieA;
    private String cookieB;

    private static final List<String> M3_SCOPES = List.of(
            "catalogue:read", "projects:read", "services:read",
            "projects:propose", "schema:propose", "proposals:read", "proposals:cancel"
    );

    @BeforeEach
    void setUp() {
        String s = UUID.randomUUID().toString().substring(0, 8);
        ownerA = userRepository.save(User.builder()
                .email("m3-a-" + s + "@test.local").username("m3_a_" + s)
                .password(passwordEncoder.encode("Secret123!")).role("USER").build());
        ownerB = userRepository.save(User.builder()
                .email("m3-b-" + s + "@test.local").username("m3_b_" + s)
                .password(passwordEncoder.encode("Secret123!")).role("USER").build());
        identityService.linkIdentity(ownerA.getId(), McpTestOAuthConfig.TEST_ISSUER, "sub-m3-a-" + s);
        tokenA = McpTestOAuthConfig.mintToken("sub-m3-a-" + s, "client-m3", M3_SCOPES);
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
    void fullProposalLifecycle_createSchemaChangeRejectCancelStaleAndHistory() throws Exception {
        HttpClient http = HttpClient.newHttpClient();

        try (McpSyncClient client = connect()) {
            // Confirm NO approval tool is exposed
            var tools = client.listTools().tools();
            assertThat(tools).extracting(McpSchema.Tool::name)
                    .contains("propose_project", "propose_schema_changes", "get_change_request",
                            "cancel_change_request", "list_project_versions", "compare_project_versions")
                    .noneMatch(n -> n.contains("approve"));

            // 1. Propose new project -> nothing created yet
            String createKey = "create-" + UUID.randomUUID();
            Map<String, Object> createArgs = Map.of(
                    "name", "Shop API",
                    "basePackage", "com.example.shop",
                    "targetFramework", "SPRING_BOOT",
                    "idempotencyKey", createKey,
                    "initialDesign", Map.of(
                            "kind", "inline",
                            "diagram", Map.of(
                                    "projectName", "shop-api",
                                    "basePackage", "com.example.shop",
                                    "entities", List.of(Map.of(
                                            "name", "Order",
                                            "attributes", List.of(
                                                    Map.of("name", "id", "type", "Long", "primaryKey", true, "nullable", false),
                                                    Map.of("name", "total", "type", "BigDecimal", "primaryKey", false, "nullable", false)
                                            )
                                    )),
                                    "relationships", List.of()
                            )
                    )
            );
            McpSchema.CallToolResult prop1 = client.callTool(new McpSchema.CallToolRequest("propose_project", createArgs));
            assertThat(prop1.isError()).isFalse();
            Map<String, Object> prop1Data = (Map<String, Object>) ((Map<String, Object>) prop1.structuredContent()).get("data");
            String createReqId = (String) prop1Data.get("requestId");
            assertThat(prop1Data.get("status")).isEqualTo("PENDING");
            assertThat(projectRepository.findByUserIdOrderByUpdatedAtDesc(ownerA.getId())).isEmpty();

            // Same key + same args -> same ID
            McpSchema.CallToolResult prop1Dup = client.callTool(new McpSchema.CallToolRequest("propose_project", createArgs));
            assertThat(((Map<String, Object>) ((Map<String, Object>) prop1Dup.structuredContent()).get("data")).get("requestId"))
                    .isEqualTo(createReqId);

            // MCP bearer token CANNOT approve via browser endpoint
            HttpResponse<String> bearerApprove = http.send(
                    HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/api/mcp/change-requests/" + createReqId + "/approve"))
                            .header("Authorization", "Bearer " + tokenA)
                            .POST(HttpRequest.BodyPublishers.noBody()).build(),
                    HttpResponse.BodyHandlers.ofString());
            assertThat(bearerApprove.statusCode()).isIn(401, 403);

            // Owner B cannot approve Owner A's proposal
            HttpResponse<String> foreignApprove = http.send(
                    HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/api/mcp/change-requests/" + createReqId + "/approve"))
                            .header("Cookie", "scaffy_token=" + cookieB)
                            .POST(HttpRequest.BodyPublishers.noBody()).build(),
                    HttpResponse.BodyHandlers.ofString());
            assertThat(foreignApprove.statusCode()).isEqualTo(404);

            // Owner A approves in browser -> project created!
            HttpResponse<String> approveCreate = http.send(
                    HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/api/mcp/change-requests/" + createReqId + "/approve"))
                            .header("Cookie", "scaffy_token=" + cookieA)
                            .POST(HttpRequest.BodyPublishers.noBody()).build(),
                    HttpResponse.BodyHandlers.ofString());
            assertThat(approveCreate.statusCode()).isEqualTo(200);
            assertThat(approveCreate.body()).contains("\"status\":\"APPLIED\"");

            List<Project> projects = projectRepository.findByUserIdOrderByUpdatedAtDesc(ownerA.getId());
            assertThat(projects).hasSize(1);
            Project project = projects.get(0);
            assertThat(project.getRevision()).isEqualTo("r1");

            // 2. Propose Payment + Refund + relationship against r1
            List<Map<String, Object>> ops = List.of(
                    Map.of("op", "addEntity", "entity", Map.of(
                            "name", "Payment",
                            "attributes", List.of(
                                    Map.of("name", "id", "type", "Long", "primaryKey", true, "nullable", false),
                                    Map.of("name", "amount", "type", "BigDecimal", "primaryKey", false, "nullable", false)
                            ))),
                    Map.of("op", "addEntity", "entity", Map.of(
                            "name", "Refund",
                            "attributes", List.of(
                                    Map.of("name", "id", "type", "Long", "primaryKey", true, "nullable", false),
                                    Map.of("name", "reason", "type", "String", "primaryKey", false, "nullable", true)
                            ))),
                    Map.of("op", "addRelationship", "relationship", Map.of(
                            "from", "Order", "to", "Payment", "type", "ONE_TO_MANY",
                            "fromField", "payments", "toField", "order",
                            "fromNullable", true, "toNullable", false))
            );
            McpSchema.CallToolResult schemaProp = client.callTool(new McpSchema.CallToolRequest("propose_schema_changes", Map.of(
                    "projectId", project.getId().toString(),
                    "revision", "r1",
                    "idempotencyKey", "pay-ref-" + UUID.randomUUID(),
                    "operations", ops
            )));
            assertThat(schemaProp.isError()).isFalse();
            String schemaReqId = (String) ((Map<String, Object>) ((Map<String, Object>) schemaProp.structuredContent()).get("data")).get("requestId");

            // Also create a second proposal against r1 that will become STALE once the first is approved
            McpSchema.CallToolResult staleCandidate = client.callTool(new McpSchema.CallToolRequest("propose_schema_changes", Map.of(
                    "projectId", project.getId().toString(),
                    "revision", "r1",
                    "idempotencyKey", "stale-" + UUID.randomUUID(),
                    "operations", List.of(Map.of("op", "setFeature", "featureId", "openApi", "enabled", true))
            )));
            String staleReqId = (String) ((Map<String, Object>) ((Map<String, Object>) staleCandidate.structuredContent()).get("data")).get("requestId");

            // Approve first proposal -> r2, 3 entities
            HttpResponse<String> approveSchema = http.send(
                    HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/api/mcp/change-requests/" + schemaReqId + "/approve"))
                            .header("Cookie", "scaffy_token=" + cookieA)
                            .POST(HttpRequest.BodyPublishers.noBody()).build(),
                    HttpResponse.BodyHandlers.ofString());
            assertThat(approveSchema.statusCode()).isEqualTo(200);
            Project updated = projectRepository.findById(project.getId()).orElseThrow();
            assertThat(updated.getRevision()).isEqualTo("r2");
            assertThat(updated.getEntityCount()).isEqualTo(3);

            // Repeat approval is idempotent
            HttpResponse<String> repeatApprove = http.send(
                    HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/api/mcp/change-requests/" + schemaReqId + "/approve"))
                            .header("Cookie", "scaffy_token=" + cookieA)
                            .POST(HttpRequest.BodyPublishers.noBody()).build(),
                    HttpResponse.BodyHandlers.ofString());
            assertThat(repeatApprove.statusCode()).isEqualTo(200);
            assertThat(projectRepository.findById(project.getId()).orElseThrow().getRevision()).isEqualTo("r2");

            // Approving stale proposal fails with 409 and marks STALE
            HttpResponse<String> approveStale = http.send(
                    HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/api/mcp/change-requests/" + staleReqId + "/approve"))
                            .header("Cookie", "scaffy_token=" + cookieA)
                            .POST(HttpRequest.BodyPublishers.noBody()).build(),
                    HttpResponse.BodyHandlers.ofString());
            assertThat(approveStale.statusCode()).isEqualTo(409);

            McpSchema.CallToolResult staleStatus = client.callTool(
                    new McpSchema.CallToolRequest("get_change_request", Map.of("requestId", staleReqId)));
            assertThat(((Map<String, Object>) ((Map<String, Object>) staleStatus.structuredContent()).get("data")).get("status"))
                    .isEqualTo("STALE");

            // Cancel a fresh proposal
            McpSchema.CallToolResult cancelTarget = client.callTool(new McpSchema.CallToolRequest("propose_schema_changes", Map.of(
                    "projectId", project.getId().toString(),
                    "revision", "r2",
                    "idempotencyKey", "cancel-" + UUID.randomUUID(),
                    "operations", List.of(Map.of("op", "setFeature", "featureId", "openApi", "enabled", true))
            )));
            String cancelReqId = (String) ((Map<String, Object>) ((Map<String, Object>) cancelTarget.structuredContent()).get("data")).get("requestId");
            McpSchema.CallToolResult cancelled = client.callTool(
                    new McpSchema.CallToolRequest("cancel_change_request", Map.of("requestId", cancelReqId)));
            assertThat(((Map<String, Object>) ((Map<String, Object>) cancelled.structuredContent()).get("data")).get("status"))
                    .isEqualTo("CANCELLED");

            // List & compare project versions
            McpSchema.CallToolResult versions = client.callTool(
                    new McpSchema.CallToolRequest("list_project_versions", Map.of("projectId", project.getId().toString())));
            assertThat(versions.isError()).isFalse();
            assertThat(((Map<String, Object>) ((Map<String, Object>) versions.structuredContent()).get("data")).get("totalCount"))
                    .isEqualTo(2);

            McpSchema.CallToolResult compared = client.callTool(
                    new McpSchema.CallToolRequest("compare_project_versions", Map.of(
                            "projectId", project.getId().toString(), "fromVersion", 1, "toVersion", 2)));
            assertThat(compared.isError()).isFalse();
        }
    }
}
