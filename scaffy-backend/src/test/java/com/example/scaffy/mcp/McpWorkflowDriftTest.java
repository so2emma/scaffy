package com.example.scaffy.mcp;

import com.example.scaffy.mcp.service.McpStepCatalogueService;
import org.junit.jupiter.api.Test;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashSet;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Ensures McpStepCatalogueService never drifts from scaffy-frontend/src/workflow/nodeDefs.ts.
 */
class McpWorkflowDriftTest {

    @Test
    void backendStepCatalogue_matchesFrontendNodeDefsExactly() throws Exception {
        Path nodeDefsPath = Path.of("..", "scaffy-frontend", "src", "workflow", "nodeDefs.ts");
        assertThat(Files.exists(nodeDefsPath)).isTrue();
        String source = Files.readString(nodeDefsPath);

        Pattern kindPattern = Pattern.compile("kind:\\s*'([a-zA-Z0-9_.]+)'");
        Matcher matcher = kindPattern.matcher(source);
        Set<String> frontendKinds = new LinkedHashSet<>();
        while (matcher.find()) {
            frontendKinds.add(matcher.group(1));
        }
        assertThat(frontendKinds).isNotEmpty();

        McpStepCatalogueService catalogue = new McpStepCatalogueService();
        Set<String> backendKinds = new LinkedHashSet<>();
        catalogue.listAll(null).forEach(d -> backendKinds.add(d.kind()));

        assertThat(backendKinds).containsExactlyInAnyOrderElementsOf(frontendKinds);
    }
}
