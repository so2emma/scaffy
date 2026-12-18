package com.example.scaffy.mcp;

import com.example.scaffy.model.Project;
import com.example.scaffy.model.User;
import com.example.scaffy.model.dto.SaveProjectRequest;
import com.example.scaffy.repository.UserRepository;
import com.example.scaffy.security.JwtUtil;
import com.example.scaffy.service.ProjectService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.security.crypto.password.PasswordEncoder;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.*;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class ProjectEventsSseIntegrationTest {

    @LocalServerPort
    private int port;

    @Autowired private UserRepository userRepository;
    @Autowired private PasswordEncoder passwordEncoder;
    @Autowired private ProjectService projectService;
    @Autowired private JwtUtil jwtUtil;

    private User ownerA;
    private User ownerB;
    private String cookieA;
    private String cookieB;

    @BeforeEach
    void setUp() {
        String s = UUID.randomUUID().toString().substring(0, 8);
        ownerA = userRepository.save(User.builder()
                .email("sse-a-" + s + "@test.local").username("sse_a_" + s)
                .password(passwordEncoder.encode("Secret123!")).role("USER").build());
        ownerB = userRepository.save(User.builder()
                .email("sse-b-" + s + "@test.local").username("sse_b_" + s)
                .password(passwordEncoder.encode("Secret123!")).role("USER").build());
        cookieA = jwtUtil.generateToken(ownerA.getEmail());
        cookieB = jwtUtil.generateToken(ownerB.getEmail());
    }

    @Test
    void sseDeliversPostCommitEventToOwner_andBlocksForeignSubscriber() throws Exception {
        SaveProjectRequest createReq = new SaveProjectRequest();
        createReq.setName("SSE Project");
        createReq.setDiagramJson("{\"projectName\":\"sse\",\"basePackage\":\"com.example.sse\",\"targetFramework\":\"SPRING_BOOT\",\"entities\":[],\"relationships\":[]}");
        createReq.setTargetFramework("SPRING_BOOT");
        Project project = projectService.createProject(ownerA.getId(), createReq, "WEB", null);

        HttpClient http = HttpClient.newHttpClient();
        URI eventsUri = URI.create("http://127.0.0.1:" + port + "/api/projects/" + project.getId() + "/events");

        // Owner B blocked with 404
        HttpResponse<String> foreignRes = http.send(
                HttpRequest.newBuilder(eventsUri).header("Cookie", "scaffy_token=" + cookieB).GET().build(),
                HttpResponse.BodyHandlers.ofString());
        assertThat(foreignRes.statusCode()).isEqualTo(404);

        // Owner A subscribes and receives post-commit update
        CompletableFuture<String> eventDataFuture = new CompletableFuture<>();
        CountDownLatch connectedLatch = new CountDownLatch(1);
        ExecutorService readerExec = Executors.newSingleThreadExecutor();
        try {
            readerExec.submit(() -> {
                try {
                    HttpResponse<java.io.InputStream> streamRes = http.send(
                            HttpRequest.newBuilder(eventsUri).header("Cookie", "scaffy_token=" + cookieA).GET().build(),
                            HttpResponse.BodyHandlers.ofInputStream());
                    assertThat(streamRes.statusCode()).isEqualTo(200);
                    try (BufferedReader br = new BufferedReader(new InputStreamReader(streamRes.body(), StandardCharsets.UTF_8))) {
                        String line;
                        while ((line = br.readLine()) != null) {
                            if (line.contains("event:connected")) {
                                connectedLatch.countDown();
                            }
                            if (line.startsWith("data:") && line.contains("PROJECT_UPDATED")) {
                                eventDataFuture.complete(line);
                                break;
                            }
                        }
                    }
                } catch (Exception e) {
                    eventDataFuture.completeExceptionally(e);
                }
            });

            assertThat(connectedLatch.await(5, TimeUnit.SECONDS)).isTrue();

            SaveProjectRequest updateReq = new SaveProjectRequest();
            updateReq.setName("SSE Project Updated");
            updateReq.setDiagramJson(project.getDiagramJson());
            updateReq.setExpectedRevision("r1");
            projectService.updateProject(ownerA.getId(), project.getId(), updateReq, "MCP", "chg-sse-1");

            String received = eventDataFuture.get(5, TimeUnit.SECONDS);
            assertThat(received).contains("\"revision\":\"r2\"");
            assertThat(received).contains("\"source\":\"MCP\"");
            assertThat(received).contains("\"requestId\":\"chg-sse-1\"");
        } finally {
            readerExec.shutdownNow();
        }
    }
}
