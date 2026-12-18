package com.example.scaffy.mcp;

import com.example.scaffy.mcp.service.McpIdentityService;
import com.example.scaffy.model.Project;
import com.example.scaffy.model.User;
import com.example.scaffy.repository.ProjectRepository;
import com.example.scaffy.repository.UserRepository;
import com.example.scaffy.service.CodeGeneratorService;
import com.example.scaffy.service.TemplateService;
import com.fasterxml.jackson.databind.ObjectMapper;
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

import java.time.OffsetDateTime;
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
        "scaffy.mcp.oauth.audience=" + McpTestOAuthConfig.TEST_AUDIENCE
})
class McpReadToolsIntegrationTest {

    @LocalServerPort
    private int port;

    @Autowired private UserRepository userRepository;
    @Autowired private ProjectRepository projectRepository;
    @Autowired private PasswordEncoder passwordEncoder;
    @Autowired private McpIdentityService identityService;
    @Autowired private CodeGeneratorService codeGeneratorService;
    @Autowired private TemplateService templateService;
    @Autowired private ObjectMapper objectMapper;

    private User ownerA;
    private User ownerB;
    private String tokenA;
    private String tokenB;

    private static final List<String> READ_SCOPES = List.of("catalogue:read", "projects:read", "services:read");

    @BeforeEach
    void setUp() {
        String s = UUID.randomUUID().toString().substring(0, 8);
        ownerA = userRepository.save(User.builder()
                .email("m1-a-" + s + "@test.local").username("m1_a_" + s)
                .password(passwordEncoder.encode("Secret123!")).role("USER").build());
        ownerB = userRepository.save(User.builder()
                .email("m1-b-" + s + "@test.local").username("m1_b_" + s)
                .password(passwordEncoder.encode("Secret123!")).role("USER").build());

        identityService.linkIdentity(ownerA.getId(), McpTestOAuthConfig.TEST_ISSUER, "sub-m1-a-" + s);
        identityService.linkIdentity(ownerB.getId(), McpTestOAuthConfig.TEST_ISSUER, "sub-m1-b-" + s);

        tokenA = McpTestOAuthConfig.mintToken("sub-m1-a-" + s, "client-a", READ_SCOPES);
        tokenB = McpTestOAuthConfig.mintToken("sub-m1-b-" + s, "client-b", READ_SCOPES);
    }

    private McpSyncClient connect(String token) {
        HttpClientStreamableHttpTransport transport = HttpClientStreamableHttpTransport
                .builder("http://127.0.0.1:" + port)
                .endpoint("/mcp")
                .customizeRequest(req -> req.header("Authorization", "Bearer " + token))
                .build();
        McpSyncClient client = McpClient.sync(transport).build();
        client.initialize();
        return client;
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> callData(McpSyncClient client, String tool, Map<String, Object> args) {
        McpSchema.CallToolResult res = client.callTool(new McpSchema.CallToolRequest(tool, args));
        assertThat(res.isError()).as("Tool %s returned error: %s", tool, res.content()).isFalse();
        Map<String, Object> env = (Map<String, Object>) res.structuredContent();
        assertThat(env.get("ok")).isEqualTo(true);
        return (Map<String, Object>) env.get("data");
    }

    @Test
    @SuppressWarnings("unchecked")
    void catalogueTools_matchBackendServicesAndTemplates() {
        try (McpSyncClient client = connect(tokenA)) {
            // Frameworks
            Map<String, Object> fwData = callData(client, "list_frameworks", Map.of());
            List<Map<String, Object>> fws = (List<Map<String, Object>>) fwData.get("frameworks");
            assertThat(fws).hasSize(codeGeneratorService.getAvailableFrameworks().size());

            // Framework features
            Map<String, Object> sbFeatures = callData(client, "get_framework_features", Map.of("frameworkId", "SPRING_BOOT"));
            assertThat(sbFeatures.get("supportsVisualWorkflows")).isEqualTo(true);
            Map<String, Object> expressFeatures = callData(client, "get_framework_features", Map.of("frameworkId", "EXPRESS"));
            assertThat(expressFeatures.get("supportsVisualWorkflows")).isEqualTo(false);
            assertThat((List<String>) expressFeatures.get("workflowLimitations")).isNotEmpty();

            // Templates
            Map<String, Object> tplList = callData(client, "list_templates", Map.of("limit", 10));
            assertThat(tplList.get("totalCount")).isEqualTo(templateService.getAvailableTemplates().size());

            // CMS Page entity & Hotel Booking
            Map<String, Object> cms = callData(client, "get_template", Map.of("templateId", "cms"));
            Map<String, Object> cmsDiagram = (Map<String, Object>) cms.get("diagram");
            List<Map<String, Object>> cmsEntities = (List<Map<String, Object>>) cmsDiagram.get("entities");
            assertThat(cmsEntities).extracting(e -> (String) e.get("name")).contains("Page", "Article");

            Map<String, Object> hotel = callData(client, "get_template", Map.of("templateId", "hotel-booking"));
            Map<String, Object> hotelDiagram = (Map<String, Object>) hotel.get("diagram");
            List<Map<String, Object>> rels = (List<Map<String, Object>>) hotelDiagram.get("relationships");
            assertThat(rels).anyMatch(r -> "Booking".equals(r.get("from")) || "Booking".equals(r.get("to")));

            // Empty account project list
            Map<String, Object> emptyProjects = callData(client, "list_projects", Map.of());
            assertThat((List<?>) emptyProjects.get("projects")).isEmpty();
            assertThat(emptyProjects.get("nextCursor")).isNull();
        }
    }

    @Test
    @SuppressWarnings("unchecked")
    void savedProjects_paginationIsolationReadOnlyAndDamagedWorkflows() throws Exception {
        String hotelJson = objectMapper.writeValueAsString(templateService.getTemplateDiagram("hotel-booking"));
        OffsetDateTime pastAccess = OffsetDateTime.now().minusDays(2);

        Project p1 = projectRepository.save(Project.builder()
                .userId(ownerA.getId()).name("Orders API").description("Owner A orders")
                .diagramJson(hotelJson).targetFramework("SPRING_BOOT").entityCount(10)
                .workflowsJson("""
                        {"version":5,"services":[{"id":"svc-1","name":"BookingService","kind":"entity","entityName":"Booking","enabled":true}],
                         "workflows":[{"id":"wf-1","serviceId":"svc-1","name":"confirmBooking","methodName":"confirmBooking","enabled":true,"customized":true,
                         "nodes":[{"id":"n1","data":{"kind":"data.findById","title":"Find","config":{"entity":"Booking","apiKey":"super-secret"}}}],"edges":[]}],
                         "stateMachines":[]}
                        """)
                .lastAccessedAt(pastAccess).build());
        Project p2 = projectRepository.save(Project.builder()
                .userId(ownerA.getId()).name("Damaged Project").description("Corrupt workflows")
                .diagramJson(hotelJson).workflowsJson("{not-valid-json")
                .targetFramework("SPRING_BOOT").entityCount(10).lastAccessedAt(pastAccess).build());
        Project p3 = projectRepository.save(Project.builder()
                .userId(ownerA.getId()).name("Third Project").description("For paging")
                .diagramJson(hotelJson).targetFramework("SPRING_BOOT").entityCount(10).lastAccessedAt(pastAccess).build());

        // Owner B project with identical name "Orders API"
        Project foreignProject = projectRepository.save(Project.builder()
                .userId(ownerB.getId()).name("Orders API").description("Owner B private")
                .diagramJson(hotelJson).targetFramework("SPRING_BOOT").entityCount(10).build());

        try (McpSyncClient clientA = connect(tokenA); McpSyncClient clientB = connect(tokenB)) {
            // Pagination: limit=2 -> page 1 has 2, page 2 has 1, nextCursor=null
            Map<String, Object> page1 = callData(clientA, "list_projects", Map.of("limit", 2));
            assertThat((List<?>) page1.get("projects")).hasSize(2);
            assertThat(page1.get("totalCount")).isEqualTo(3);
            String cursor = (String) page1.get("nextCursor");
            assertThat(cursor).isNotNull();

            Map<String, Object> page2 = callData(clientA, "list_projects", Map.of("limit", 2, "cursor", cursor));
            assertThat((List<?>) page2.get("projects")).hasSize(1);
            assertThat(page2.get("nextCursor")).isNull();

            // Foreign cursor rejected for Owner B
            McpSchema.CallToolResult badCursor = clientB.callTool(
                    new McpSchema.CallToolRequest("list_projects", Map.of("limit", 2, "cursor", cursor)));
            assertThat(badCursor.isError()).isTrue();

            // Owner A cannot access Owner B's project -> NOT_FOUND
            McpSchema.CallToolResult foreignRead = clientA.callTool(
                    new McpSchema.CallToolRequest("get_project", Map.of("projectId", foreignProject.getId().toString())));
            assertThat(foreignRead.isError()).isTrue();
            Map<String, Object> foreignErr = (Map<String, Object>) ((Map<String, Object>) foreignRead.structuredContent()).get("error");
            assertThat(foreignErr.get("code")).isEqualTo("NOT_FOUND");

            // Get project + get_schema + list_services for p1
            Map<String, Object> proj = callData(clientA, "get_project", Map.of("projectId", p1.getId().toString()));
            String rev = (String) proj.get("revision");
            assertThat(rev).isNotBlank();

            Map<String, Object> bookingSchema = callData(clientA, "get_schema",
                    Map.of("projectId", p1.getId().toString(), "revision", rev, "entityName", "Booking"));
            List<Map<String, Object>> entities = (List<Map<String, Object>>) bookingSchema.get("entities");
            assertThat(entities).hasSize(1);
            assertThat(entities.get(0).get("name")).isEqualTo("Booking");
            assertThat((List<?>) entities.get(0).get("relatedEdges")).isNotEmpty();

            Map<String, Object> svcs = callData(clientA, "list_services",
                    Map.of("projectId", p1.getId().toString(), "revision", rev));
            assertThat(svcs.get("workflowsStatus")).isEqualTo("V5");
            assertThat(svcs.toString()).doesNotContain("super-secret");

            // Damaged workflows project still permits schema read with warning
            McpSchema.CallToolResult damagedRes = clientA.callTool(
                    new McpSchema.CallToolRequest("get_schema", Map.of("projectId", p2.getId().toString())));
            assertThat(damagedRes.isError()).isFalse();
            Map<String, Object> damagedEnv = (Map<String, Object>) damagedRes.structuredContent();
            assertThat((List<String>) damagedEnv.get("warnings")).isNotEmpty();

            // Verify reads did NOT touch lastAccessedAt
            Project reloaded = projectRepository.findById(p1.getId()).orElseThrow();
            assertThat(reloaded.getLastAccessedAt().toInstant())
                    .isCloseTo(pastAccess.toInstant(), org.assertj.core.api.Assertions.within(2, java.time.temporal.ChronoUnit.SECONDS));

            // Resources & prompts
            McpSchema.ReadResourceResult fwRes = clientA.readResource(new McpSchema.ReadResourceRequest("scaffy://frameworks"));
            assertThat(((McpSchema.TextResourceContents) fwRes.contents().get(0)).text()).contains("SPRING_BOOT");

            McpSchema.ReadResourceResult projRes = clientA.readResource(
                    new McpSchema.ReadResourceRequest("scaffy://projects/" + p1.getId()));
            assertThat(((McpSchema.TextResourceContents) projRes.contents().get(0)).text()).contains(rev);

            // Foreign resource read denied
            assertThatThrownBy(() -> clientA.readResource(
                    new McpSchema.ReadResourceRequest("scaffy://projects/" + foreignProject.getId())))
                    .isInstanceOf(Exception.class);

            McpSchema.GetPromptResult prompt = clientA.getPrompt(
                    new McpSchema.GetPromptRequest("review_schema", Map.of("projectId", p1.getId().toString())));
            assertThat(prompt.messages()).isNotEmpty();
        }
    }
}
