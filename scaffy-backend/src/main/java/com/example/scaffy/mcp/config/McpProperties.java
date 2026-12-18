package com.example.scaffy.mcp.config;

import lombok.Data;
import org.springframework.boot.context.properties.ConfigurationProperties;

import java.util.ArrayList;
import java.util.List;

@Data
@ConfigurationProperties(prefix = "scaffy.mcp")
public class McpProperties {

    /** Master switch. Disabled by default so no MCP endpoint is exposed unless explicitly opted in. */
    private boolean enabled = false;

    /** Public base URI used to construct OAuth protected resource metadata, review URLs and download links. */
    private String publicBaseUri = "http://localhost:8080";

    /** Public frontend base URI used for browser review/approval URLs. */
    private String frontendBaseUri = "http://localhost:3000";

    /** Streamable HTTP endpoint path. */
    private String endpoint = "/mcp";

    /** Explicit allowlist of trusted browser Origins. Native MCP clients omitting Origin are permitted. */
    private List<String> allowedOrigins = new ArrayList<>(List.of("http://localhost:3000"));

    private OAuth oauth = new OAuth();
    private Limits limits = new Limits();
    private Features features = new Features();
    private Storage storage = new Storage();

    @Data
    public static class OAuth {
        /** Expected JWT issuer (`iss`). Required when MCP is enabled. */
        private String issuer = "";

        /** Expected JWT audience / resource indicator (`aud`). Required when MCP is enabled. */
        private String audience = "";

        /** Optional JWK Set URI for validating OAuth access tokens. */
        private String jwkSetUri = "";

        /** Advertised authorization server URLs in RFC 9728 protected resource metadata. */
        private List<String> authorizationServers = new ArrayList<>();

        /** Supported OAuth scopes advertised in protected resource metadata. */
        private List<String> scopesSupported = new ArrayList<>(List.of(
                "catalogue:read",
                "projects:read",
                "services:read",
                "schema:validate",
                "code:preview",
                "code:generate",
                "projects:propose",
                "schema:propose",
                "services:propose",
                "proposals:read",
                "proposals:cancel",
                "workflows:simulate"
        ));
    }

    @Data
    public static class Limits {
        private int maxRequestBytes = 1024 * 1024; // 1 MiB
        private int maxPreviewBytes = 64 * 1024;   // 64 KiB
        private int maxPatchOperations = 100;
        private int defaultPageLimit = 25;
        private int maxPageLimit = 100;
        private int artifactTtlMinutes = 15;
        private int proposalTtlHours = 24;
        private int generationTimeoutSeconds = 60;
        private int generationConcurrency = 4;
        private int maxSimSteps = 200;
        private int maxSimLoopIterations = 50;
        private int maxSimDepth = 5;
        private int maxSimTraceBytes = 64 * 1024;
    }

    @Data
    public static class Features {
        private boolean readsEnabled = true;
        private boolean generationEnabled = true;
        private boolean proposalsEnabled = true;
        private boolean workflowsEnabled = true;
        private boolean promptsEnabled = true;
        private boolean sseEnabled = true;
    }

    @Data
    public static class Storage {
        private String artifactDir = System.getProperty("java.io.tmpdir") + "/scaffy-mcp-artifacts";
        private long maxTotalArtifactBytes = 256L * 1024 * 1024; // 256 MiB
    }
}
