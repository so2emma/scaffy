package com.example.scaffy.model;

import lombok.AllArgsConstructor;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.ArrayList;
import java.util.List;

/**
 * Lightweight summary of enabled workflows attached to a diagram so backend Spring Boot
 * generation (pom.xml dependencies, Flyway migrations, Spring Security rules) stays aligned
 * with the merged workflow Java code.
 */
@Data
@NoArgsConstructor
@AllArgsConstructor
public class WorkflowIntegrationSpec {
    private boolean hasWorkflows;
    private boolean backgroundJobsEnabled;
    private boolean usesMail;
    private boolean usesHttp;
    private boolean usesScheduling;
    private List<String> apiPaths = new ArrayList<>();
    private List<String> secretWebhookPaths = new ArrayList<>();
    private List<String> publicWebhookPaths = new ArrayList<>();
}
