package com.example.scaffy.model.dto;

import jakarta.validation.constraints.NotBlank;
import lombok.Data;

@Data
public class SaveProjectRequest {
    @NotBlank
    private String name;
    private String description;
    @NotBlank
    private String diagramJson;
    private String workflowsJson;  // optional, null means client didn't send workflows
    private Boolean clearWorkflows; // explicit opt-in to clear workflowsJson to null
    private String targetFramework;
    private Integer entityCount;
    private String versionNote;  // optional note for the version being saved
    private String expectedRevision; // optional optimistic concurrency token (e.g. "r1")
}
