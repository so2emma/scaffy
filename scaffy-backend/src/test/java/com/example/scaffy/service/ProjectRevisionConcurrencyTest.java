package com.example.scaffy.service;

import com.example.scaffy.exception.ProjectRevisionConflictException;
import com.example.scaffy.model.Project;
import com.example.scaffy.model.User;
import com.example.scaffy.model.dto.SaveProjectRequest;
import com.example.scaffy.repository.ProjectRepository;
import com.example.scaffy.repository.ProjectVersionRepository;
import com.example.scaffy.repository.UserRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.security.crypto.password.PasswordEncoder;

import java.util.UUID;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest
class ProjectRevisionConcurrencyTest {

    @Autowired private ProjectService projectService;
    @Autowired private ProjectRepository projectRepository;
    @Autowired private ProjectVersionRepository versionRepository;
    @Autowired private UserRepository userRepository;
    @Autowired private PasswordEncoder passwordEncoder;

    private User owner;

    @BeforeEach
    void setUp() {
        String s = UUID.randomUUID().toString().substring(0, 8);
        owner = userRepository.save(User.builder()
                .email("rev-" + s + "@test.local").username("rev_" + s)
                .password(passwordEncoder.encode("Secret123!")).role("USER").build());
    }

    private SaveProjectRequest req(String name, String diagramJson, String workflowsJson, String expectedRev) {
        SaveProjectRequest r = new SaveProjectRequest();
        r.setName(name);
        r.setDiagramJson(diagramJson);
        r.setWorkflowsJson(workflowsJson);
        r.setTargetFramework("SPRING_BOOT");
        r.setExpectedRevision(expectedRev);
        return r;
    }

    @Test
    void twoConcurrentWritersAgainstSameRevision_exactlyOneWins() throws Exception {
        String d0 = "{\"projectName\":\"race\",\"basePackage\":\"com.example.race\",\"targetFramework\":\"SPRING_BOOT\",\"entities\":[],\"relationships\":[]}";
        Project created = projectService.createProject(owner.getId(), req("Race", d0, "{\"version\":5,\"services\":[],\"workflows\":[]}", null), "WEB", null);
        assertThat(created.getRevision()).isEqualTo("r1");

        CountDownLatch ready = new CountDownLatch(2);
        CountDownLatch go = new CountDownLatch(1);
        AtomicInteger successes = new AtomicInteger();
        AtomicInteger conflicts = new AtomicInteger();

        ExecutorService exec = Executors.newFixedThreadPool(2);
        try {
            Runnable writerA = () -> {
                ready.countDown();
                try { go.await(); } catch (InterruptedException ignored) {}
                try {
                    projectService.updateProject(owner.getId(), created.getId(),
                            req("Race-A", d0, null, "r1"), "WEB", null);
                    successes.incrementAndGet();
                } catch (ProjectRevisionConflictException ex) {
                    assertThat(ex.getCurrentRevision()).isEqualTo("r2");
                    conflicts.incrementAndGet();
                }
            };
            Runnable writerB = () -> {
                ready.countDown();
                try { go.await(); } catch (InterruptedException ignored) {}
                try {
                    projectService.updateProject(owner.getId(), created.getId(),
                            req("Race-B", d0, null, "r1"), "MCP", "chg-1");
                    successes.incrementAndGet();
                } catch (ProjectRevisionConflictException ex) {
                    assertThat(ex.getCurrentRevision()).isEqualTo("r2");
                    conflicts.incrementAndGet();
                }
            };

            Future<?> f1 = exec.submit(writerA);
            Future<?> f2 = exec.submit(writerB);
            assertThat(ready.await(5, TimeUnit.SECONDS)).isTrue();
            go.countDown();
            f1.get(10, TimeUnit.SECONDS);
            f2.get(10, TimeUnit.SECONDS);
        } finally {
            exec.shutdownNow();
        }

        assertThat(successes.get()).isEqualTo(1);
        assertThat(conflicts.get()).isEqualTo(1);
        Project finalProj = projectRepository.findById(created.getId()).orElseThrow();
        assertThat(finalProj.getRevision()).isEqualTo("r2");
        assertThat(finalProj.getWorkflowsJson()).isNotNull(); // null workflowsJson did not wipe saved workflows
        assertThat(versionRepository.countByProjectId(created.getId())).isEqualTo(2); // v1 + 1 new snapshot
    }

    @Test
    void readTouchAndClearWorkflowsSemantics() {
        String d0 = "{\"projectName\":\"wf\",\"basePackage\":\"com.example.wf\",\"targetFramework\":\"SPRING_BOOT\",\"entities\":[],\"relationships\":[]}";
        Project created = projectService.createProject(owner.getId(), req("WF", d0, "{\"version\":5,\"services\":[],\"workflows\":[]}", null), "WEB", null);
        assertThat(created.getRevision()).isEqualTo("r1");

        // Touching access does NOT increment revision
        projectService.getProjectAndTouchAccess(owner.getId(), created.getId());
        assertThat(projectRepository.findById(created.getId()).orElseThrow().getRevision()).isEqualTo("r1");

        // Schema-only update without workflowsJson preserves workflows
        projectService.updateProject(owner.getId(), created.getId(), req("WF2", d0, null, "r1"), "WEB", null);
        Project afterSchemaOnly = projectRepository.findById(created.getId()).orElseThrow();
        assertThat(afterSchemaOnly.getRevision()).isEqualTo("r2");
        assertThat(afterSchemaOnly.getWorkflowsJson()).isNotNull();

        // Explicit clearWorkflows=true clears workflows
        SaveProjectRequest clearReq = req("WF3", d0, null, "r2");
        clearReq.setClearWorkflows(true);
        projectService.updateProject(owner.getId(), created.getId(), clearReq, "WEB", null);
        Project afterClear = projectRepository.findById(created.getId()).orElseThrow();
        assertThat(afterClear.getRevision()).isEqualTo("r3");
        assertThat(afterClear.getWorkflowsJson()).isNull();
    }
}
