package com.example.scaffy.service;

import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.FeatureDescriptor;

import java.util.List;
import java.util.Map;

/**
 * Contributes extra files to a generated project without touching the core {@link CodeGenerator}.
 *
 * <p>Every addon is a Spring bean; generators collect them via constructor injection of
 * {@code List<GeneratorAddon>}. This keeps each optional capability (auth, admin panel,
 * regeneration manifest, deploy pipelines, ...) in its own file, so features can be added
 * independently without merge conflicts in the generator.
 *
 * <p>Contract:
 * <ul>
 *   <li>{@link #files(GenContext)} returns paths <em>relative to the project root</em>, mapped to
 *       file content. Returning an empty map is valid and means "nothing to add".</li>
 *   <li>Addons must not mutate the {@link GenContext}.</li>
 *   <li>Addons must be deterministic: the same diagram must always produce the same files, since
 *       the output feeds both the downloadable zip and the code preview.</li>
 *   <li>Path collisions with core templates are rejected by the generator, so addons should use
 *       their own subpackages/directories.</li>
 * </ul>
 */
public interface GeneratorAddon {

    /** Stable identifier, used in logs and error messages. Usually matches the feature toggle id. */
    String id();

    /** Framework ids this addon can contribute to, e.g. {@code "SPRING_BOOT"}. */
    boolean appliesTo(String frameworkId);

    /**
     * Whether this addon should run for the given diagram. Default: the feature toggle whose id
     * equals {@link #id()} is enabled.
     */
    default boolean enabled(DiagramDto diagram) {
        return diagram.isFeatureEnabled(id());
    }

    /** Files to add, keyed by project-root-relative path. */
    Map<String, String> files(GenContext ctx) throws Exception;

    /**
     * Maven {@code <dependency>} XML blocks this addon needs in the generated project's pom.
     * Returned verbatim, so each element must be a well-formed {@code <dependency>...</dependency>}.
     * Collected before the pom is rendered, which is why addons cannot edit {@code pom.xml.ftl}.
     */
    default List<String> mavenDependencies(GenContext ctx) {
        return List.of();
    }

    /**
     * Lines appended to the generated {@code application.properties}. Each element is one line;
     * comments are allowed. Collected before the properties file is rendered.
     */
    default List<String> applicationProperties(GenContext ctx) {
        return List.of();
    }

    /**
     * Toggles this addon advertises to the UI. Generators merge these into their own feature list so
     * a new addon shows up in the framework selector without editing the generator.
     */
    default List<FeatureDescriptor> features() {
        return List.of();
    }

    /**
     * Ordering hint; lower runs first. Addons that read files produced by other addons (such as a
     * regeneration manifest that must observe the final file set) should use a high value.
     */
    default int order() {
        return 100;
    }
}
