package com.example.scaffy.mcp;

import com.example.scaffy.mcp.service.McpIdentityService;
import com.example.scaffy.model.Project;
import com.example.scaffy.model.User;
import com.example.scaffy.model.dto.SaveProjectRequest;
import com.example.scaffy.repository.UserRepository;
import com.example.scaffy.security.JwtUtil;
import com.example.scaffy.service.ProjectService;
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
        "scaffy.mcp.oauth.issuer=" + McpTestOAuthConfig.TEST_ISSUER,
        "scaffy.mcp.oauth.audience=" + McpTestOAuthConfig.TEST_AUDIENCE
})
class McpWorkflowsIntegrationTest {

    @LocalServerPort
    private int port;

    @Autowired private UserRepository userRepository;
    @Autowired private PasswordEncoder passwordEncoder;
    @Autowired private McpIdentityService identityService;
    @Autowired private ProjectService projectService;
    @Autowired private JwtUtil browserJwtUtil;

    private User owner;
    private String token;
    private String cookie;

    private static final List<String> M4_SCOPES = List.of(
            "catalogue:read", "projects:read", "services:read",
            "services:propose", "workflows:simulate", "code:preview"
    );

    @BeforeEach
    void setUp() {
        String s = UUID.randomUUID().toString().substring(0, 8);
        owner = userRepository.save(User.builder()
                .email("m4-" + s + "@test.local").username("m4_" + s)
                .password(passwordEncoder.encode("Secret123!")).role("USER").build());
        identityService.linkIdentity(owner.getId(), McpTestOAuthConfig.TEST_ISSUER, "sub-m4-" + s);
        token = McpTestOAuthConfig.mintToken("sub-m4-" + s, "client-m4", M4_SCOPES);
        cookie = browserJwtUtil.generateToken(owner.getEmail());
    }

    private McpSyncClient connect() {
        HttpClientStreamableHttpTransport transport = HttpClientStreamableHttpTransport
                .builder("http://127.0.0.1:" + port)
                .endpoint("/mcp")
                .customizeRequest(req -> req.header("Authorization", "Bearer " + token))
                .build();
        McpSyncClient client = McpClient.sync(transport).build();
        client.initialize();
        return client;
    }

    @Test
    @SuppressWarnings("unchecked")
    void checkoutWorkflow_authorRejectInvalidApproveValidateSimulateAndPreview() throws Exception {
        SaveProjectRequest createReq = new SaveProjectRequest();
        createReq.setName("Checkout Shop");
        createReq.setTargetFramework("SPRING_BOOT");
        createReq.setDiagramJson("""
                {"projectName":"checkout-shop","basePackage":"com.example.checkout","targetFramework":"SPRING_BOOT",
                 "entities":[
                   {"name":"Product","attributes":[
                     {"name":"id","type":"Long","primaryKey":true,"nullable":false},
                     {"name":"name","type":"String","primaryKey":false,"nullable":false},
                     {"name":"stock","type":"Integer","primaryKey":false,"nullable":false}
                   ]}
                 ],"relationships":[]}
                """);
        Project project = projectService.createProject(owner.getId(), createReq, "WEB", null);

        try (McpSyncClient client = connect()) {
            // 1. Discover step types
            McpSchema.CallToolResult stepTypes = client.callTool(
                    new McpSchema.CallToolRequest("list_step_types", Map.of("frameworkId", "SPRING_BOOT")));
            assertThat(stepTypes.isError()).isFalse();
            Map<String, Object> stData = (Map<String, Object>) ((Map<String, Object>) stepTypes.structuredContent()).get("data");
            assertThat((List<?>) stData.get("stepTypes")).hasSize(25);

            // 2. Invalid connection handle rejected
            McpSchema.CallToolResult invalidConn = client.callTool(new McpSchema.CallToolRequest("propose_workflow_changes", Map.of(
                    "projectId", project.getId().toString(),
                    "revision", "r1",
                    "idempotencyKey", "bad-handle-" + UUID.randomUUID(),
                    "operations", List.of(
                            Map.of("op", "addService", "tempId", "$svc", "service", Map.of("name", "CheckoutService", "kind", "standalone")),
                            Map.of("op", "addOperation", "tempId", "$wf", "serviceId", "$svc", "operation", Map.of("name", "checkoutOrder", "methodName", "checkoutOrder")),
                            Map.of("op", "addStep", "tempId", "$n1", "workflowId", "$wf", "step", Map.of("kind", "entry.method", "title", "Entry")),
                            Map.of("op", "addStep", "tempId", "$n2", "workflowId", "$wf", "step", Map.of("kind", "control.return", "title", "Return")),
                            Map.of("op", "connectSteps", "workflowId", "$wf", "sourceId", "$n1", "sourceHandle", "bogus_handle", "targetId", "$n2")
                    )
            )));
            assertThat(invalidConn.isError()).isTrue();

            // 3. Valid checkout workflow proposal with success + insufficient stock branches
            List<Map<String, Object>> validOps = List.of(
                    Map.of("op", "addService", "tempId", "$svc", "service", Map.of("name", "CheckoutService", "kind", "standalone", "basePath", "/api/checkout")),
                    Map.of("op", "addOperation", "tempId", "$wf", "serviceId", "$svc", "operation", Map.of(
                            "name", "checkoutOrder", "methodName", "checkoutOrder", "returnType", "Map<String, Object>")),
                    Map.of("op", "addStep", "tempId", "$entry", "workflowId", "$wf", "step", Map.of("kind", "entry.method", "title", "Start Checkout")),
                    Map.of("op", "addStep", "tempId", "$find", "workflowId", "$wf", "step", Map.of(
                            "kind", "data.find", "title", "Find Product",
                            "config", Map.of("entity", "Product", "mode", "one", "output", "product",
                                    "filters", List.of(Map.of("field", "id", "op", "eq", "value", "{{productId}}"))))),
                    Map.of("op", "addStep", "tempId", "$check", "workflowId", "$wf", "step", Map.of(
                            "kind", "logic.if", "title", "Has Enough Stock",
                            "config", Map.of("conditions", List.of(Map.of("left", "{{product.stock}}", "op", "gte", "right", "{{quantity}}"))))),
                    Map.of("op", "addStep", "tempId", "$ok", "workflowId", "$wf", "step", Map.of(
                            "kind", "control.return", "title", "Return Product",
                            "config", Map.of("value", "{{product}}"))),
                    Map.of("op", "addStep", "tempId", "$fail", "workflowId", "$wf", "step", Map.of(
                            "kind", "control.throw", "title", "Insufficient Stock",
                            "config", Map.of("status", 409, "message", "Insufficient stock"))),
                    Map.of("op", "connectSteps", "workflowId", "$wf", "sourceId", "$entry", "sourceHandle", "next", "targetId", "$find"),
                    Map.of("op", "connectSteps", "workflowId", "$wf", "sourceId", "$find", "sourceHandle", "next", "targetId", "$check"),
                    Map.of("op", "connectSteps", "workflowId", "$wf", "sourceId", "$check", "sourceHandle", "true", "targetId", "$ok"),
                    Map.of("op", "connectSteps", "workflowId", "$wf", "sourceId", "$check", "sourceHandle", "false", "targetId", "$fail")
            );

            McpSchema.CallToolResult propRes = client.callTool(new McpSchema.CallToolRequest("propose_workflow_changes", Map.of(
                    "projectId", project.getId().toString(),
                    "revision", "r1",
                    "idempotencyKey", "checkout-" + UUID.randomUUID(),
                    "operations", validOps
            )));
            assertThat(propRes.isError()).isFalse();
            Map<String, Object> propData = (Map<String, Object>) ((Map<String, Object>) propRes.structuredContent()).get("data");
            String requestId = (String) propData.get("requestId");
            Map<String, Object> impact = (Map<String, Object>) propData.get("impact");
            Map<String, String> tempMap = (Map<String, String>) impact.get("tempIdMapping");
            String workflowId = tempMap.get("$wf");

            // Approve in browser
            HttpClient http = HttpClient.newHttpClient();
            HttpResponse<String> approveRes = http.send(
                    HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/api/mcp/change-requests/" + requestId + "/approve"))
                            .header("Cookie", "scaffy_token=" + cookie)
                            .POST(HttpRequest.BodyPublishers.noBody()).build(),
                    HttpResponse.BodyHandlers.ofString());
            assertThat(approveRes.statusCode()).isEqualTo(200);

            // 4. Validate workflow
            McpSchema.CallToolResult valRes = client.callTool(new McpSchema.CallToolRequest("validate_workflow", Map.of(
                    "projectId", project.getId().toString(), "revision", "r2", "workflowId", workflowId)));
            assertThat(valRes.isError()).isFalse();
            Map<String, Object> valData = (Map<String, Object>) ((Map<String, Object>) valRes.structuredContent()).get("data");
            assertThat(valData.get("valid")).isEqualTo(true);

            // 5. Simulate SUCCESS branch (stock=10, quantity=2)
            Map<String, Object> sampleData = Map.of("Product", List.of(Map.of("id", 1, "name", "Keyboard", "stock", 10)));
            McpSchema.CallToolResult simOk = client.callTool(new McpSchema.CallToolRequest("simulate_workflow", Map.of(
                    "projectId", project.getId().toString(),
                    "revision", "r2",
                    "workflowId", workflowId,
                    "inputs", Map.of("productId", 1, "quantity", 2),
                    "sampleData", sampleData
            )));
            assertThat(simOk.isError()).isFalse();
            Map<String, Object> okData = (Map<String, Object>) ((Map<String, Object>) simOk.structuredContent()).get("data");
            assertThat(okData.get("simulatedOnly")).isEqualTo(true);
            assertThat(okData.get("stoppedReason")).isEqualTo("RETURNED");
            assertThat((Map<String, Object>) okData.get("result")).containsEntry("name", "Keyboard");

            // 6. Simulate INSUFFICIENT STOCK branch (stock=10, quantity=25)
            McpSchema.CallToolResult simFail = client.callTool(new McpSchema.CallToolRequest("simulate_workflow", Map.of(
                    "projectId", project.getId().toString(),
                    "revision", "r2",
                    "workflowId", workflowId,
                    "inputs", Map.of("productId", 1, "quantity", 25),
                    "sampleData", sampleData
            )));
            assertThat(simFail.isError()).isFalse();
            Map<String, Object> failData = (Map<String, Object>) ((Map<String, Object>) simFail.structuredContent()).get("data");
            assertThat(failData.get("stoppedReason")).isEqualTo("THROWN");
            assertThat((Map<String, Object>) failData.get("thrownError")).containsEntry("message", "Insufficient stock");

            // 7. Preview generated Spring Boot code -> CheckoutServiceImpl.java exists!
            McpSchema.CallToolResult previewRes = client.callTool(new McpSchema.CallToolRequest("preview_code", Map.of(
                    "source", Map.of("kind", "project", "projectId", project.getId().toString(), "revision", "r2"),
                    "mode", "manifest"
            )));
            assertThat(previewRes.isError()).isFalse();
            Map<String, Object> prevData = (Map<String, Object>) ((Map<String, Object>) previewRes.structuredContent()).get("data");
            List<Map<String, Object>> files = (List<Map<String, Object>>) prevData.get("files");
            assertThat(files).extracting(f -> (String) f.get("path")).anyMatch(p -> p.endsWith("CheckoutServiceImpl.java"));
        }
    }
}
