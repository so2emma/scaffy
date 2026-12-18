package com.example.scaffy.mcp;

import com.example.scaffy.mcp.protocol.McpDomainException;
import com.example.scaffy.mcp.protocol.McpErrorCode;
import com.example.scaffy.mcp.service.McpProjectProjectionService;
import com.example.scaffy.model.Project;
import com.example.scaffy.service.CodeGeneratorService;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@SpringBootTest
class McpProjectionTest {

    @Autowired private McpProjectProjectionService projectionService;
    @Autowired private CodeGeneratorService codeGeneratorService;
    @Autowired private ObjectMapper objectMapper;

    private Project loadFixture(String filename) throws Exception {
        Path p = Path.of("..", "contracts", "fixtures", "mcp", filename);
        JsonNode root = objectMapper.readTree(Files.readString(p));
        JsonNode proj = root.get("project");
        String diagramJson = objectMapper.writeValueAsString(proj.get("diagramJson"));
        String workflowsJson = null;
        if (proj.has("workflowsJsonRaw")) {
            workflowsJson = proj.get("workflowsJsonRaw").asText();
        } else if (proj.has("workflowsJson") && !proj.get("workflowsJson").isNull()) {
            workflowsJson = objectMapper.writeValueAsString(proj.get("workflowsJson"));
        }
        return Project.builder()
                .name(proj.get("name").asText())
                .targetFramework(proj.get("targetFramework").asText())
                .diagramJson(diagramJson)
                .workflowsJson(workflowsJson)
                .entityCount(proj.path("entityCount").asInt(0))
                .build();
    }

    @Test
    void normalCrudFixture_keepsServicesNullForDefaultCrudAndIsDeterministic() throws Exception {
        Project project = loadFixture("normal-crud.json");
        var r1 = projectionService.project(project, false);
        var r2 = projectionService.project(project, false);

        assertThat(r1.hasVisualWorkflows()).isFalse();
        assertThat(r1.diagram().getServices()).isNull();
        assertThat(r1.revision()).isEqualTo(r2.revision());
        assertThat(r1.diagram()).isEqualTo(r2.diagram());
    }

    @Test
    void editedSpringServiceFixture_preservesDisabledOpAndCustomLogicInCodegen() throws Exception {
        Project project = loadFixture("edited-spring-service.json");
        var res = projectionService.project(project, false);

        assertThat(res.hasVisualWorkflows()).isTrue();
        assertThat(res.workflowsIncluded()).isTrue();
        assertThat(res.diagram().getServices()).hasSize(1);
        var svc = res.diagram().getServices().get(0);
        assertThat(svc.getOperations()).hasSize(2);
        assertThat(svc.getOperations().get(0).getMethodName()).isEqualTo("deleteOrder");
        assertThat(svc.getOperations().get(0).isEnabled()).isFalse();
        assertThat(svc.getOperations().get(1).getMethodName()).isEqualTo("confirmOrder");
        assertThat(svc.getOperations().get(1).isEnabled()).isTrue();

        Map<String, String> preview = codeGeneratorService.generateFullPreview(res.diagram());
        String serviceImpl = preview.entrySet().stream()
                .filter(e -> e.getKey().endsWith("OrderServiceImpl.java"))
                .map(Map.Entry::getValue)
                .findFirst().orElseThrow();
        assertThat(serviceImpl).contains("confirmOrder");
    }

    @Test
    void deletedServiceStateMachineAndJobFixture_preservesStateMachinesAndJobs() throws Exception {
        Project project = loadFixture("deleted-service-sm-job.json");
        var res = projectionService.project(project, false);

        assertThat(res.diagram().getServices()).hasSize(2);
        assertThat(res.diagram().getStateMachines()).hasSize(1);
        assertThat(res.diagram().getStateMachines().get(0).getId()).isEqualTo("sm-ticket");
    }

    @Test
    void legacyWorkflowArray_migratesOnCopyWithWarning() throws Exception {
        Project project = loadFixture("legacy-workflow-array.json");
        var res = projectionService.project(project, false);

        assertThat(res.workflowsIncluded()).isTrue();
        assertThat(res.warnings()).anyMatch(w -> w.toLowerCase().contains("legacy"));
        assertThat(res.diagram().getServices()).isNotEmpty();
    }

    @Test
    void malformedWorkflows_failsWithoutSchemaOnly_andSucceedsWithSchemaOnly() throws Exception {
        Project project = loadFixture("malformed-workflows.json");
        assertThatThrownBy(() -> projectionService.project(project, false))
                .isInstanceOf(McpDomainException.class)
                .extracting(e -> ((McpDomainException) e).getCode())
                .isEqualTo(McpErrorCode.UNSUPPORTED_SNAPSHOT);

        var schemaOnly = projectionService.project(project, true);
        assertThat(schemaOnly.workflowsIncluded()).isFalse();
        assertThat(schemaOnly.warnings()).isNotEmpty();
    }

    @Test
    void nonSpringWithWorkflow_requiresExplicitSchemaOnly() throws Exception {
        Project project = loadFixture("non-spring-with-workflow.json");
        assertThatThrownBy(() -> projectionService.project(project, false))
                .isInstanceOf(McpDomainException.class)
                .extracting(e -> ((McpDomainException) e).getCode())
                .isEqualTo(McpErrorCode.UNSUPPORTED_FEATURE);

        var schemaOnly = projectionService.project(project, true);
        assertThat(schemaOnly.workflowsIncluded()).isFalse();
        assertThat(schemaOnly.warnings()).isNotEmpty();
    }

    @Test
    void literalSecretInWorkflowStep_isRejectedBeforeExport() {
        Project project = Project.builder()
                .name("SecretLeak")
                .targetFramework("SPRING_BOOT")
                .diagramJson("""
                        {"projectName":"secret-leak","basePackage":"com.example.leak","targetFramework":"SPRING_BOOT",
                         "entities":[{"name":"Order","attributes":[{"name":"id","type":"Long","primaryKey":true,"nullable":false}]}],
                         "relationships":[]}
                        """)
                .workflowsJson("""
                        {"version":5,
                         "services":[{"id":"s1","name":"OrderService","kind":"entity","entityName":"Order","enabled":true}],
                         "workflows":[{"id":"w1","serviceId":"s1","name":"callExt","methodName":"callExt","enabled":true,"customized":true,
                           "nodes":[{"id":"n1","data":{"kind":"integration.http","title":"Call","config":{"apiKey":"sk-live-12345"}}}],"edges":[]}],
                         "stateMachines":[]}
                        """)
                .build();

        assertThatThrownBy(() -> projectionService.project(project, false))
                .isInstanceOf(McpDomainException.class)
                .extracting(e -> ((McpDomainException) e).getCode())
                .isEqualTo(McpErrorCode.INVALID_DESIGN);
    }
}
