package com.example.scaffy.mcp;

import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class McpDisabledIntegrationTest {

    @LocalServerPort
    private int port;

    @Test
    void whenMcpDisabled_noMcpOrMetadataEndpointsExposed_andRestWorks() throws Exception {
        HttpClient http = HttpClient.newHttpClient();

        // /mcp is not registered -> blocked by normal security chain (403) rather than MCP 401 bearer challenge
        HttpResponse<String> mcpRes = http.send(
                HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/mcp"))
                        .GET().build(),
                HttpResponse.BodyHandlers.ofString());
        assertThat(mcpRes.statusCode()).isIn(401, 403, 404);
        assertThat(mcpRes.headers().firstValue("WWW-Authenticate")).isEmpty();

        // Metadata controller is not registered
        HttpResponse<String> metaRes = http.send(
                HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/.well-known/oauth-protected-resource"))
                        .GET().build(),
                HttpResponse.BodyHandlers.ofString());
        assertThat(metaRes.statusCode()).isNotEqualTo(200);

        // Normal REST scaffold endpoint still works
        HttpResponse<String> restRes = http.send(
                HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/api/scaffold/frameworks"))
                        .GET().build(),
                HttpResponse.BodyHandlers.ofString());
        assertThat(restRes.statusCode()).isEqualTo(200);
        assertThat(restRes.body()).contains("SPRING_BOOT");
    }
}
