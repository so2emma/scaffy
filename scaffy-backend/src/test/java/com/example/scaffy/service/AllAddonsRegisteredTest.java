package com.example.scaffy.service;

import com.example.scaffy.model.AttributeDto;
import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.EntityDto;
import com.example.scaffy.service.addon.*;
import com.example.scaffy.service.impl.SpringBootCodeGenerator;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;

/**
 * Guards the wiring the application actually uses at runtime.
 *
 * <p>Spring injects {@code List<GeneratorAddon>} containing EVERY addon bean, and
 * {@code applyAddons()} calls {@link GeneratorAddon#enabled(DiagramDto)} on all of them for every
 * generation. Most other tests construct {@code SpringBootCodeGenerator} with a hand-picked addon
 * list, so they cannot catch an addon that misbehaves merely by being *registered* while switched
 * off. That gap previously hid a real defect: AdminPanelAddon.enabled() validated its authRoles
 * dependency before checking its own toggle, so it threw on every generation that did not ask for
 * an admin panel - which is the default for virtually every user.
 */
public class AllAddonsRegisteredTest {

    /** Mirrors the production bean list. */
    private SpringBootCodeGenerator generatorWithAllAddons() {
        List<GeneratorAddon> allAddons = List.of(
                new AuthRolesAddon(),
                new WorkflowIntegrationAddon(),
                new AdminPanelAddon(),
                new SafeRegenerationAddon(),
                new ProdProfilesAddon(),
                new DeployPipelineAddon()
        );
        return new SpringBootCodeGenerator(allAddons);
    }

    private DiagramDto plainDiagram() {
        DiagramDto diagram = new DiagramDto();
        diagram.setProjectName("PlainApp");
        diagram.setBasePackage("com.example.plain");
        diagram.setEntities(List.of(new EntityDto("Note", "notes", List.of(
                new AttributeDto("id", "Long", null, true, false, true, null),
                new AttributeDto("body", "String", null, false, false, false, null)
        ))));
        return diagram;
    }

    @Test
    public void generatesWithNoOptionalFeaturesEvenWhenEveryAddonIsRegistered() throws Exception {
        DiagramDto diagram = plainDiagram();   // enabledFeatures left null: nothing switched on

        Map<String, String> files = assertDoesNotThrow(
                () -> generatorWithAllAddons().buildProjectFiles(diagram),
                "A default generation must not be broken by addons that are merely registered");

        // Core output is present...
        assertTrue(files.containsKey("pom.xml"));
        assertTrue(files.containsKey("src/main/java/com/example/plain/entity/Note.java"));

        // ...and no addon contributed anything, since every toggle is off.
        assertFalse(files.containsKey("src/main/java/com/example/plain/auth/config/SecurityConfig.java"));
        assertFalse(files.containsKey("src/main/java/com/example/plain/admin/AdminController.java"));
        assertFalse(files.containsKey(".scaffy/manifest.json"));
        assertFalse(files.containsKey("src/main/resources/application-prod.properties"));
        assertFalse(files.containsKey(".github/workflows/deploy.yml"));
    }

    @Test
    public void emptyFeatureMapIsAlsoSafe() throws Exception {
        DiagramDto diagram = plainDiagram();
        diagram.setEnabledFeatures(Map.of());
        assertDoesNotThrow(() -> generatorWithAllAddons().buildProjectFiles(diagram));
    }

    @Test
    public void unrelatedFeaturesDoNotTriggerTheAdminPanelDependencyCheck() throws Exception {
        DiagramDto diagram = plainDiagram();
        diagram.setEnabledFeatures(Map.of("prodProfiles", true, "deployPipeline", true));

        Map<String, String> files = assertDoesNotThrow(
                () -> generatorWithAllAddons().buildProjectFiles(diagram));
        assertTrue(files.containsKey("src/main/resources/application-prod.properties"));
        assertFalse(files.containsKey("src/main/java/com/example/plain/admin/AdminController.java"));
    }

    @Test
    public void adminPanelWithoutAuthRolesIsRefused() {
        DiagramDto diagram = plainDiagram();
        diagram.setEnabledFeatures(Map.of("adminPanel", true));   // authRoles deliberately absent

        IllegalStateException ex = assertThrows(IllegalStateException.class,
                () -> generatorWithAllAddons().buildProjectFiles(diagram),
                "An unauthenticated admin panel exposing CRUD over every table must be refused");
        assertTrue(ex.getMessage().contains("authRoles"),
                "Error must explain the missing dependency, got: " + ex.getMessage());
    }
}
