package com.example.scaffy.controller;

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
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.transaction.annotation.Transactional;

import static org.junit.jupiter.api.Assertions.*;

@SpringBootTest
@Transactional
public class ProjectControllerTest {

    @Autowired
    private ProjectController projectController;

    @Autowired
    private ProjectRepository projectRepository;

    @Autowired
    private ProjectVersionRepository versionRepository;

    @Autowired
    private UserRepository userRepository;

    private User testUser;
    private Authentication auth;

    @BeforeEach
    public void setUp() {
        // Create a test user
        testUser = new User();
        testUser.setEmail("test@example.com");
        testUser.setUsername("testuser");
        testUser.setPassword("password");
        testUser = userRepository.save(testUser);
        
        auth = new UsernamePasswordAuthenticationToken(testUser, null, testUser.getAuthorities());
    }

    @Test
    public void testWorkflowsJsonRoundTrip() {
        // Create project with workflows
        String diagramJson = "{\"entities\":[{\"name\":\"User\"}]}";
        String workflowsJson = "[{\"id\":\"wf1\",\"name\":\"Test Workflow\",\"nodes\":[],\"edges\":[]}]";
        
        SaveProjectRequest createReq = new SaveProjectRequest();
        createReq.setName("Test Project");
        createReq.setDescription("Test Description");
        createReq.setDiagramJson(diagramJson);
        createReq.setWorkflowsJson(workflowsJson);
        createReq.setTargetFramework("spring-boot");
        createReq.setEntityCount(1);
        
        var createResp = projectController.createProject(createReq, auth);
        assertTrue(createResp.getStatusCode().is2xxSuccessful());
        String projectId = createResp.getBody().getId().toString();
        
        // Get the project and verify workflowsJson was saved
        var getResp = projectController.getProject(java.util.UUID.fromString(projectId), auth);
        assertTrue(getResp.getStatusCode().is2xxSuccessful());
        Project project = (Project) getResp.getBody();
        assertNotNull(project);
        assertEquals(workflowsJson, project.getWorkflowsJson());
    }

    @Test
    public void testWorkflowsJsonNullSafetyGuard() {
        // Create project with workflows
        String diagramJson = "{\"entities\":[{\"name\":\"User\"}]}";
        String workflowsJson = "[{\"id\":\"wf1\",\"name\":\"Test Workflow\",\"nodes\":[],\"edges\":[]}]";
        
        SaveProjectRequest createReq = new SaveProjectRequest();
        createReq.setName("Test Project");
        createReq.setDiagramJson(diagramJson);
        createReq.setWorkflowsJson(workflowsJson);
        createReq.setTargetFramework("spring-boot");
        createReq.setEntityCount(1);
        
        var createResp = projectController.createProject(createReq, auth);
        String projectId = createResp.getBody().getId().toString();
        
        // Update project with new diagram but NULL workflowsJson
        // This simulates a diagram-only client that doesn't know about workflows
        String newDiagramJson = "{\"entities\":[{\"name\":\"User\"},{\"name\":\"Post\"}]}";
        SaveProjectRequest updateReq = new SaveProjectRequest();
        updateReq.setName("Updated Project");
        updateReq.setDiagramJson(newDiagramJson);
        updateReq.setWorkflowsJson(null);  // null means "client didn't send workflows"
        updateReq.setEntityCount(2);
        
        var updateResp = projectController.updateProject(
            java.util.UUID.fromString(projectId), updateReq, auth);
        assertTrue(updateResp.getStatusCode().is2xxSuccessful());
        
        // Get the project and verify workflowsJson was NOT wiped
        var getResp = projectController.getProject(java.util.UUID.fromString(projectId), auth);
        Project project = (Project) getResp.getBody();
        assertNotNull(project);
        assertEquals(newDiagramJson, project.getDiagramJson(), "Diagram should be updated");
        assertEquals(workflowsJson, project.getWorkflowsJson(), 
            "Workflows should NOT be wiped when null is sent");
    }

    @Test
    public void testWorkflowsJsonCanBeExplicitlyCleared() {
        // Create project with workflows
        String diagramJson = "{\"entities\":[{\"name\":\"User\"}]}";
        String workflowsJson = "[{\"id\":\"wf1\",\"name\":\"Test Workflow\",\"nodes\":[],\"edges\":[]}]";
        
        SaveProjectRequest createReq = new SaveProjectRequest();
        createReq.setName("Test Project");
        createReq.setDiagramJson(diagramJson);
        createReq.setWorkflowsJson(workflowsJson);
        createReq.setEntityCount(1);
        
        var createResp = projectController.createProject(createReq, auth);
        String projectId = createResp.getBody().getId().toString();
        
        // Update with empty JSON array to clear workflows
        SaveProjectRequest updateReq = new SaveProjectRequest();
        updateReq.setDiagramJson(diagramJson);
        updateReq.setWorkflowsJson("[]");  // explicit empty array
        
        projectController.updateProject(java.util.UUID.fromString(projectId), updateReq, auth);
        
        // Verify workflows were cleared
        var getResp = projectController.getProject(java.util.UUID.fromString(projectId), auth);
        Project project = (Project) getResp.getBody();
        assertEquals("[]", project.getWorkflowsJson());
    }

    @Test
    public void testVersionSnapshotIncludesWorkflows() {
        // Create project with workflows
        String diagramJson1 = "{\"entities\":[{\"name\":\"User\"}]}";
        String workflowsJson1 = "[{\"id\":\"wf1\",\"name\":\"Workflow 1\"}]";
        
        SaveProjectRequest createReq = new SaveProjectRequest();
        createReq.setName("Test Project");
        createReq.setDiagramJson(diagramJson1);
        createReq.setWorkflowsJson(workflowsJson1);
        createReq.setEntityCount(1);
        
        var createResp = projectController.createProject(createReq, auth);
        String projectId = createResp.getBody().getId().toString();
        
        // Update project with new diagram and workflows (creates version 2)
        String diagramJson2 = "{\"entities\":[{\"name\":\"User\"},{\"name\":\"Post\"}]}";
        String workflowsJson2 = "[{\"id\":\"wf1\",\"name\":\"Workflow 2\"}]";
        
        SaveProjectRequest updateReq = new SaveProjectRequest();
        updateReq.setDiagramJson(diagramJson2);
        updateReq.setWorkflowsJson(workflowsJson2);
        updateReq.setEntityCount(2);
        
        projectController.updateProject(java.util.UUID.fromString(projectId), updateReq, auth);
        
        // Verify version 2 contains the OLD state (before the update)
        var version2Resp = projectController.getVersion(
            java.util.UUID.fromString(projectId), 2, auth);
        assertTrue(version2Resp.getStatusCode().is2xxSuccessful());
        var version2 = (com.example.scaffy.model.ProjectVersion) version2Resp.getBody();
        assertEquals(diagramJson1, version2.getDiagramJson(), 
            "Version should snapshot the OLD diagram state");
        assertEquals(workflowsJson1, version2.getWorkflowsJson(), 
            "Version should snapshot the OLD workflow state");
    }

    @Test
    public void testRestoreVersionRestoresWorkflows() {
        // Create project with initial state
        String diagramJson1 = "{\"entities\":[{\"name\":\"User\"}]}";
        String workflowsJson1 = "[{\"id\":\"wf1\",\"name\":\"Original Workflow\"}]";
        
        SaveProjectRequest createReq = new SaveProjectRequest();
        createReq.setName("Test Project");
        createReq.setDiagramJson(diagramJson1);
        createReq.setWorkflowsJson(workflowsJson1);
        createReq.setEntityCount(1);
        
        var createResp = projectController.createProject(createReq, auth);
        String projectId = createResp.getBody().getId().toString();
        
        // Update to new state (creates version 2)
        String diagramJson2 = "{\"entities\":[{\"name\":\"User\"},{\"name\":\"Post\"}]}";
        String workflowsJson2 = "[{\"id\":\"wf1\",\"name\":\"Modified Workflow\"}]";
        
        SaveProjectRequest updateReq = new SaveProjectRequest();
        updateReq.setDiagramJson(diagramJson2);
        updateReq.setWorkflowsJson(workflowsJson2);
        updateReq.setEntityCount(2);
        
        projectController.updateProject(java.util.UUID.fromString(projectId), updateReq, auth);
        
        // Restore version 1
        var restoreResp = projectController.restoreVersion(
            java.util.UUID.fromString(projectId), 1, auth);
        assertTrue(restoreResp.getStatusCode().is2xxSuccessful());
        
        // Verify both diagram AND workflows were restored
        var getResp = projectController.getProject(java.util.UUID.fromString(projectId), auth);
        Project project = (Project) getResp.getBody();
        assertEquals(diagramJson1, project.getDiagramJson(), 
            "Diagram should be restored to version 1");
        assertEquals(workflowsJson1, project.getWorkflowsJson(), 
            "Workflows should be restored to version 1");
    }
}
