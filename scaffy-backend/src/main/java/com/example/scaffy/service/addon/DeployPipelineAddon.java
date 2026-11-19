package com.example.scaffy.service.addon;

import com.example.scaffy.model.FeatureDescriptor;
import com.example.scaffy.service.GenContext;
import com.example.scaffy.service.GeneratorAddon;
import org.springframework.stereotype.Component;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Generates deployment pipeline configuration and platform-specific deploy configs.
 * Includes GitHub Actions deploy workflow, Fly.io and Render configs.
 * Integrates with prodProfiles addon by using the same environment variables.
 */
@Component
public class DeployPipelineAddon implements GeneratorAddon {

    @Override
    public String id() {
        return "deployPipeline";
    }

    @Override
    public boolean appliesTo(String frameworkId) {
        return "SPRING_BOOT".equals(frameworkId);
    }

    @Override
    public List<FeatureDescriptor> features() {
        return List.of(new FeatureDescriptor(
                "deployPipeline",
                "CI/CD Deploy Pipeline",
                "GitHub Actions deploy workflow with Fly.io and Render deployment configs",
                false
        ));
    }

    @Override
    public int order() {
        // After prodProfiles (40), but before safeRegeneration (1000)
        return 60;
    }

    @Override
    public Map<String, String> files(GenContext ctx) throws Exception {
        Map<String, String> files = new HashMap<>();
        
        String projectName = ctx.projectName();
        boolean hasDockerFile = ctx.feature("dockerFile");
        boolean hasProdProfiles = ctx.feature("prodProfiles");
        
        Map<String, Object> model = new HashMap<>();
        model.put("projectName", projectName);
        model.put("projectNameSnake", toSnakeCase(projectName));
        model.put("hasDockerFile", hasDockerFile);
        model.put("hasProdProfiles", hasProdProfiles);
        
        // Generate deploy workflow (distinct from ci.yml to avoid collision)
        String deployWorkflow = ctx.render("deploy/github-deploy.yml.ftl", model);
        files.put(".github/workflows/deploy.yml", deployWorkflow);
        
        // Generate Fly.io configuration
        String flyConfig = ctx.render("deploy/fly.toml.ftl", model);
        files.put("fly.toml", flyConfig);
        
        // Generate Render configuration
        String renderConfig = ctx.render("deploy/render.yaml.ftl", model);
        files.put("render.yaml", renderConfig);
        
        // Generate deployment README section
        String deployReadme = ctx.render("deploy/DEPLOY.md.ftl", model);
        files.put("DEPLOY.md", deployReadme);
        
        return files;
    }

    private static String toSnakeCase(String str) {
        if (str == null) return "";
        return str.replaceAll("([a-z0-9])([A-Z])", "$1_$2").toLowerCase();
    }
}
