package com.example.scaffy.service;

import com.example.scaffy.model.AttributeDto;
import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.EntityDto;
import com.example.scaffy.service.addon.AdminPanelAddon;
import com.example.scaffy.service.addon.AuthRolesAddon;
import com.example.scaffy.service.impl.SpringBootCodeGenerator;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;

/**
 * Regression test for a real defect: the auth and admin addons used to emit
 * {@code entity/User.java}, {@code entity/Role.java}, {@code repository/UserRepository.java} and
 * {@code controller/AdminController.java} directly into the base package, and tables named
 * {@code users} / {@code roles}.
 *
 * <p>Because the core generator derives those exact same paths from the diagram's entities, a user
 * who modelled an entity called {@code User} (very common) could not generate at all: applyAddons()
 * threw "would overwrite already generated file". Even without Flyway, two JPA entities mapped to
 * {@code users} would fail Hibernate's duplicate-table check.
 *
 * <p>The fix isolates addon output in dedicated {@code auth} / {@code admin} subpackages and
 * prefixes the auth tables. These tests pin that behaviour using the worst-case entity names.
 */
public class AddonNameCollisionTest {

    /** Entity names that previously broke generation outright. */
    private DiagramDto collidingDiagram() {
        DiagramDto diagram = new DiagramDto();
        diagram.setProjectName("CollisionSystem");
        diagram.setBasePackage("com.example.collision");
        diagram.setEnabledFeatures(Map.of("authRoles", true, "adminPanel", true));
        diagram.setEntities(List.of(
                new EntityDto("User", "users", List.of(
                        new AttributeDto("id", "Long", null, true, false, true, null),
                        new AttributeDto("nickname", "String", null, false, false, false, null)
                )),
                new EntityDto("Role", "roles", List.of(
                        new AttributeDto("id", "Long", null, true, false, true, null),
                        new AttributeDto("label", "String", null, false, false, false, null)
                )),
                new EntityDto("Admin", "admins", List.of(
                        new AttributeDto("id", "Long", null, true, false, true, null),
                        new AttributeDto("note", "String", null, false, false, false, null)
                ))
        ));
        return diagram;
    }

    private SpringBootCodeGenerator generator() {
        return new SpringBootCodeGenerator(List.of(new AuthRolesAddon(), new AdminPanelAddon()));
    }

    @Test
    public void authAndAdminDoNotCollideWithUserModelledEntities() throws Exception {
        Map<String, String> files = assertDoesNotThrow(
                () -> generator().buildProjectFiles(collidingDiagram()),
                "Generation must succeed even when the diagram defines User/Role/Admin entities");

        // The diagram's own entities keep the natural locations.
        assertTrue(files.containsKey("src/main/java/com/example/collision/entity/User.java"));
        assertTrue(files.containsKey("src/main/java/com/example/collision/entity/Role.java"));
        assertTrue(files.containsKey("src/main/java/com/example/collision/repository/UserRepository.java"));
        assertTrue(files.containsKey("src/main/java/com/example/collision/controller/AdminController.java"),
                "Core generator still owns the Admin entity's controller");

        // Addon output lives in its own subpackages, so nothing is shadowed.
        assertTrue(files.containsKey("src/main/java/com/example/collision/auth/entity/User.java"));
        assertTrue(files.containsKey("src/main/java/com/example/collision/auth/repository/UserRepository.java"));
        assertTrue(files.containsKey("src/main/java/com/example/collision/auth/config/SecurityConfig.java"));
        assertTrue(files.containsKey("src/main/java/com/example/collision/admin/AdminController.java"));

        // The diagram's User entity and the auth User entity must not claim the same table.
        String authUser = files.get("src/main/java/com/example/collision/auth/entity/User.java");
        assertTrue(authUser.contains("auth_users"), "Auth user entity must use its own table");
        assertFalse(authUser.contains("@Table(name = \"users\")"),
                "Auth user entity must not claim the diagram's users table");
    }

    @Test
    public void collidingNamesStillProduceACompilingProject(@TempDir Path tempDir) throws Exception {
        Map<String, String> files = generator().buildProjectFiles(collidingDiagram());

        Path projectRoot = tempDir.resolve("collision_system");
        for (Map.Entry<String, String> file : files.entrySet()) {
            Path path = projectRoot.resolve(file.getKey());
            Files.createDirectories(path.getParent());
            Files.writeString(path, file.getValue());
        }

        ProcessBuilder pb = new ProcessBuilder("mvn", "clean", "compile");
        pb.directory(projectRoot.toFile());
        pb.redirectErrorStream(true);
        Process process = pb.start();

        StringBuilder output = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(process.getInputStream()))) {
            String line;
            while ((line = reader.readLine()) != null) {
                output.append(line).append('\n');
            }
        }
        assertTrue(process.waitFor(300, java.util.concurrent.TimeUnit.SECONDS), "Maven build timed out");
        assertEquals(0, process.exitValue(),
                "Project with colliding entity names must still compile:\n" + output);
    }
}
