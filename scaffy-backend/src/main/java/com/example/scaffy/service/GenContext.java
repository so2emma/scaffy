package com.example.scaffy.service;

import com.example.scaffy.model.DiagramDto;

import java.util.List;
import java.util.Map;

/**
 * Everything a {@link GeneratorAddon} needs to emit files for one generation run.
 *
 * <p>The context is built once per request by the framework's {@link CodeGenerator} and handed to
 * every applicable addon. Addons must treat it as read-only: mutating {@link #rootModel()} or
 * {@link #preparedEntities()} would leak state into the core templates and into sibling addons.
 *
 * <p>Paths: {@link #projectFolder()} and {@link #packagePath()} both end with {@code /} so they can
 * be concatenated directly. Addons return paths <em>relative to the project root</em>
 * (i.e. without {@link #projectFolder()}); the caller prefixes it for zip entries and full previews.
 */
public record GenContext(
        DiagramDto diagram,
        /** Freemarker model used by the core templates (basePackage, entities, preparedEntities, ...). */
        Map<String, Object> rootModel,
        /** Per-entity Freemarker models, in the same order as {@code diagram.getEntities()}. */
        List<Map<String, Object>> preparedEntities,
        /** Project root inside the archive, e.g. {@code "my_app/"}. */
        String projectFolder,
        /** Java source root for the base package, e.g. {@code "src/main/java/com/example/app/"}. */
        String packagePath,
        /** Entity name -> primary key Java type. */
        Map<String, String> entityIdTypes,
        /** Entity name -> database table name. */
        Map<String, String> tableNames,
        /** Entity name -> primary key column name. */
        Map<String, String> pkColumnNames,
        /**
         * Unmodifiable view of the files already produced in this run (core templates plus addons
         * with a lower {@link GeneratorAddon#order()}), keyed by project-root-relative path.
         * Lets addons such as a regeneration manifest observe the final file set.
         */
        Map<String, String> emitted,
        /** Renders a Freemarker template from {@code classpath:/templates/generator}. */
        TemplateRenderer renderer
) {

    /** Renders a Freemarker template from {@code classpath:/templates/generator}. */
    @FunctionalInterface
    public interface TemplateRenderer {
        String render(String templateName, Map<String, Object> model) throws Exception;
    }

    public String basePackage() {
        return diagram.getBasePackage();
    }

    public String projectName() {
        return diagram.getProjectName();
    }

    /** Convenience delegate so addons can call {@code ctx.render(...)} directly. */
    public String render(String templateName, Map<String, Object> model) throws Exception {
        return renderer.render(templateName, model);
    }

    /** True when the named feature toggle is on for this generation run. */
    public boolean feature(String featureId) {
        return diagram.isFeatureEnabled(featureId);
    }
}
