package com.example.scaffy.service.impl;

import com.example.scaffy.model.*;
import com.example.scaffy.service.CodeGenerator;
import com.example.scaffy.service.DockerFileGenerator;
import com.example.scaffy.service.GenContext;
import com.example.scaffy.service.GeneratorAddon;
import com.example.scaffy.service.codegen.SpringServiceCodegen;
import com.example.scaffy.service.codegen.SpringServiceSupportEmitter;
import freemarker.template.Configuration;
import freemarker.template.Template;
import freemarker.template.TemplateExceptionHandler;
import org.springframework.stereotype.Service;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import java.util.List;

@Service
public class SpringBootCodeGenerator implements CodeGenerator {

    private final Configuration freemarkerConfig;
    private final List<GeneratorAddon> addons;

    public SpringBootCodeGenerator() {
        this(List.of());
    }

    @org.springframework.beans.factory.annotation.Autowired
    public SpringBootCodeGenerator(List<GeneratorAddon> addons) {
        this.addons = addons.stream()
                .filter(a -> a.appliesTo("SPRING_BOOT"))
                .sorted(java.util.Comparator.comparingInt(GeneratorAddon::order))
                .toList();
        this.freemarkerConfig = new Configuration(Configuration.VERSION_2_3_32);
        this.freemarkerConfig.setClassForTemplateLoading(this.getClass(), "/templates/generator");
        this.freemarkerConfig.setDefaultEncoding("UTF-8");
        // Source literals must never contain locale-specific thousands separators.
        this.freemarkerConfig.setNumberFormat("computer");
        this.freemarkerConfig.setTemplateExceptionHandler(TemplateExceptionHandler.RETHROW_HANDLER);
        this.freemarkerConfig.setLogTemplateExceptions(false);
        this.freemarkerConfig.setWrapUncheckedExceptions(true);
        this.freemarkerConfig.setFallbackOnNullLoopVariable(false);
    }

    @Override
    public String getFrameworkId() {
        return "SPRING_BOOT";
    }

    @Override
    public String getDisplayName() {
        return "Spring Boot";
    }

    @Override
    public String getLanguage() {
        return "Java";
    }

    @Override
    public String getDescription() {
        return "Maven · JPA · Hibernate";
    }

    @Override
    public String getColor() {
        return "#4ade80";
    }

    @Override
    public List<FeatureDescriptor> getAvailableFeatures() {
        List<FeatureDescriptor> all = new ArrayList<>(List.of(
                new FeatureDescriptor("openApi", "OpenAPI / Swagger Docs", "Generates OpenAPI 3.0 documentation with Swagger UI", true),
                new FeatureDescriptor("mockitoTests", "Mockito Unit Tests", "Generates service-layer unit tests using Mockito", false),
                new FeatureDescriptor("flywayMigration", "Flyway Migration", "Generates versioned SQL migration scripts for Flyway", false),
                new FeatureDescriptor("dockerFile", "Dockerfile + Compose + CI", "Generates Dockerfile, docker-compose.yml, and GitHub Actions CI workflow", false)
        ));
        // Addons advertise their own toggles so new capabilities appear in the UI without editing this list.
        Set<String> seen = all.stream().map(FeatureDescriptor::id).collect(java.util.stream.Collectors.toCollection(HashSet::new));
        for (GeneratorAddon addon : addons) {
            for (FeatureDescriptor f : addon.features()) {
                if (seen.add(f.id())) all.add(f);
            }
        }
        return all;
    }

    @Override
    public boolean supports(String framework) {
        return "SPRING_BOOT".equalsIgnoreCase(framework) || framework == null || framework.trim().isEmpty();
    }

    /** Per-diagram data shared by every output path, computed once. */
    private record Prep(
            Map<String, String> entityIdTypes,
            Map<String, String> tableNames,
            Map<String, String> pkColumnNames,
            List<Map<String, Object>> preparedEntities,
            Map<String, Object> rootModel
    ) {}

    private Prep prepare(DiagramDto diagram) {
        Map<String, String> entityIdTypes = new HashMap<>();
        Map<String, String> tableNames = new HashMap<>();
        Map<String, String> pkColumnNames = new HashMap<>();
        for (EntityDto entity : diagram.getEntities()) {
            String idType = entity.getAttributes().stream()
                    .filter(AttributeDto::isPrimaryKey)
                    .map(AttributeDto::getType)
                    .findFirst()
                    .orElse("Long");
            entityIdTypes.put(entity.getName(), idType);
            tableNames.put(entity.getName(), entity.getTableName());

            String pkColumnName = entity.getAttributes().stream()
                    .filter(AttributeDto::isPrimaryKey)
                    .map(attr -> toSnakeCase(attr.getName()))
                    .findFirst()
                    .orElse("id");
            pkColumnNames.put(entity.getName(), pkColumnName);
        }

        List<Map<String, Object>> preparedEntities = new ArrayList<>();
        for (EntityDto entity : diagram.getEntities()) {
            preparedEntities.add(prepareEntityModel(entity, diagram, entityIdTypes));
        }

        Map<String, Object> rootModel = new HashMap<>();
        rootModel.put("basePackage", diagram.getBasePackage());
        rootModel.put("projectName", diagram.getProjectName());
        rootModel.put("entities", diagram.getEntities());
        rootModel.put("relationships", diagram.getRelationships());
        rootModel.put("entityIdTypes", entityIdTypes);
        rootModel.put("tableNames", tableNames);
        rootModel.put("pkColumnNames", pkColumnNames);
        rootModel.put("preparedEntities", preparedEntities);
        rootModel.put("openApiSupport", diagram.isOpenApiSupport());
        rootModel.put("generateTestStubs", diagram.isGenerateTestStubs());
        rootModel.put("flywayMigration", diagram.isFlywayMigration());

        return new Prep(entityIdTypes, tableNames, pkColumnNames, preparedEntities, rootModel);
    }

    /** Java source root for the diagram's base package, ending with {@code /}. */
    private String packagePathOf(DiagramDto diagram) {
        return "src/main/java/" + diagram.getBasePackage().replace('.', '/') + "/";
    }

    /** Project root folder name inside the archive, ending with {@code /}. */
    private String projectFolderOf(DiagramDto diagram) {
        return toSnakeCase(diagram.getProjectName()) + "/";
    }

    /**
     * Builds every file of the generated project, keyed by path <em>relative to the project root</em>.
     * Single source of truth for the downloadable zip, the full preview, and the addon pipeline, so the
     * three can never drift apart.
     */
    public Map<String, String> buildProjectFiles(DiagramDto diagram) throws Exception {
        Prep prep = prepare(diagram);
        Map<String, Object> rootModel = prep.rootModel();
        List<Map<String, Object>> preparedEntities = prep.preparedEntities();
        String packagePath = packagePathOf(diagram);

        Map<String, String> files = new LinkedHashMap<>();

        SpringServiceSupportEmitter.ServiceUsageSummary serviceUsage = SpringServiceSupportEmitter.analyze(diagram);
        rootModel.put("hasBusinessException", serviceUsage.usesBusinessException());

        // Addons declare pom dependencies and property lines before those two files are rendered,
        // which is what lets them stay out of the shared templates entirely.
        collectAddonContributions(diagram, prep, rootModel);

        files.put("pom.xml", renderTemplateToString("pom.xml.ftl", rootModel));
        files.put("src/main/resources/application.properties", renderTemplateToString("application.properties.ftl", rootModel));

        if (diagram.isFlywayMigration()) {
            files.put("src/main/resources/db/migration/V1__init.sql", renderTemplateToString("V1__init.sql.ftl", rootModel));
        }

        // Project slugs can contain separators and leading digits that Java class names cannot.
        StringBuilder className = new StringBuilder();
        for (String part : diagram.getProjectName().split("[^a-zA-Z0-9]+")) {
            if (!part.isEmpty()) className.append(Character.toUpperCase(part.charAt(0))).append(part.substring(1));
        }
        if (className.isEmpty() || Character.isDigit(className.charAt(0))) className.insert(0, "Project");
        String applicationClass = className + "Application";
        rootModel.put("applicationClass", applicationClass);
        files.put(packagePath + applicationClass + ".java", renderTemplateToString("Application.java.ftl", rootModel));
        files.put(packagePath + "exception/ResourceNotFoundException.java", renderTemplateToString("ResourceNotFoundException.java.ftl", rootModel));
        files.put(packagePath + "exception/GlobalExceptionHandler.java", renderTemplateToString("GlobalExceptionHandler.java.ftl", rootModel));

        boolean useServiceCodegen = diagram.getServices() != null;
        Set<String> declaredEntityServices = new HashSet<>();
        if (useServiceCodegen) {
            for (ServiceSpecDto svc : diagram.getServices()) {
                if (svc != null && "entity".equalsIgnoreCase(svc.getKind()) && svc.getEntityName() != null) {
                    declaredEntityServices.add(svc.getEntityName());
                }
            }
        }

        for (int i = 0; i < diagram.getEntities().size(); i++) {
            EntityDto entity = diagram.getEntities().get(i);
            Map<String, Object> entityModel = preparedEntities.get(i);
            String name = entity.getName();

            // Enums first so the entity's imports always resolve.
            @SuppressWarnings("unchecked")
            List<Map<String, Object>> enums = (List<Map<String, Object>>) entityModel.get("enums");
            for (Map<String, Object> enumData : enums) {
                files.put(packagePath + "entity/" + enumData.get("enumClassName") + ".java", renderTemplateToString("Enum.java.ftl", enumData));
            }

            files.put(packagePath + "entity/" + name + ".java", renderTemplateToString("Entity.java.ftl", entityModel));
            files.put(packagePath + "dto/" + name + "RequestDto.java", renderTemplateToString("RequestDto.java.ftl", entityModel));
            files.put(packagePath + "dto/" + name + "ResponseDto.java", renderTemplateToString("ResponseDto.java.ftl", entityModel));
            files.put(packagePath + "mapper/" + name + "Mapper.java", renderTemplateToString("Mapper.java.ftl", entityModel));

            if (!useServiceCodegen) {
                files.put(packagePath + "repository/" + name + "Repository.java", renderTemplateToString("Repository.java.ftl", entityModel));
                files.put(packagePath + "service/" + name + "Service.java", renderTemplateToString("Service.java.ftl", entityModel));
                files.put(packagePath + "service/impl/" + name + "ServiceImpl.java", renderTemplateToString("ServiceImpl.java.ftl", entityModel));
                files.put(packagePath + "controller/" + name + "Controller.java", renderTemplateToString("Controller.java.ftl", entityModel));
            } else if (!declaredEntityServices.contains(name)) {
                // Entity not explicitly listed in diagram.services -> fall back to standard CRUD templates
                files.put(packagePath + "service/" + name + "Service.java", renderTemplateToString("Service.java.ftl", entityModel));
                files.put(packagePath + "service/impl/" + name + "ServiceImpl.java", renderTemplateToString("ServiceImpl.java.ftl", entityModel));
                files.put(packagePath + "controller/" + name + "Controller.java", renderTemplateToString("Controller.java.ftl", entityModel));
            }
        }

        String testPath = "src/test/java/" + diagram.getBasePackage().replace('.', '/') + "/service/";
        if (useServiceCodegen) {
            SpringServiceCodegen.GeneratedServicesResult svcRes =
                    SpringServiceCodegen.generate(diagram, preparedEntities, packagePath, testPath);
            files.putAll(svcRes.files());
            if (diagram.isGenerateTestStubs()) {
                for (int i = 0; i < diagram.getEntities().size(); i++) {
                    String name = diagram.getEntities().get(i).getName();
                    if (!declaredEntityServices.contains(name)) {
                        files.put(testPath + name + "ServiceImplTest.java", renderTemplateToString("ServiceImplTest.java.ftl", preparedEntities.get(i)));
                    }
                }
            }
        } else if (diagram.isGenerateTestStubs()) {
            for (int i = 0; i < diagram.getEntities().size(); i++) {
                String name = diagram.getEntities().get(i).getName();
                files.put(testPath + name + "ServiceImplTest.java", renderTemplateToString("ServiceImplTest.java.ftl", preparedEntities.get(i)));
            }
        }

        if (diagram.isFeatureEnabled("dockerFile")) {
            String framework = getFrameworkId();
            String projName = diagram.getProjectName();
            files.put("Dockerfile", DockerFileGenerator.generateDockerfile(framework, projName));
            files.put("docker-compose.yml", DockerFileGenerator.generateDockerCompose(framework, projName));
            files.put(".github/workflows/ci.yml", DockerFileGenerator.generateGithubActionsWorkflow(framework, projName));
            files.put(".env.example", DockerFileGenerator.generateDotEnvExample(framework, projName));
        }

        applyAddons(diagram, prep, files);
        return files;
    }

    /** Builds the context handed to addons. {@code emitted} is the file map produced so far. */
    private GenContext contextFor(DiagramDto diagram, Prep prep, Map<String, String> emitted) {
        return new GenContext(
                diagram, prep.rootModel(), prep.preparedEntities(),
                projectFolderOf(diagram), packagePathOf(diagram),
                prep.entityIdTypes(), prep.tableNames(), prep.pkColumnNames(),
                Collections.unmodifiableMap(emitted), this::renderTemplateToString);
    }

    /**
     * Gathers Maven dependencies and property lines from enabled addons into the Freemarker model,
     * so {@code pom.xml.ftl} and {@code application.properties.ftl} need no per-feature edits.
     */
    private void collectAddonContributions(DiagramDto diagram, Prep prep, Map<String, Object> rootModel) {
        List<String> deps = new ArrayList<>();
        List<String> props = new ArrayList<>();
        GenContext ctx = contextFor(diagram, prep, Map.of());
        for (GeneratorAddon addon : addons) {
            if (!addon.enabled(diagram)) continue;
            deps.addAll(addon.mavenDependencies(ctx));
            props.addAll(addon.applicationProperties(ctx));
        }
        rootModel.put("addonDependencies", String.join("\n", deps));
        rootModel.put("addonProperties", String.join("\n", props));
    }

    /**
     * Runs every enabled addon, in {@link GeneratorAddon#order()} order, appending its files.
     * An addon that would clobber an existing path fails the request rather than silently winning,
     * because a shadowed core file is almost always a bug in the addon.
     */
    private void applyAddons(DiagramDto diagram, Prep prep, Map<String, String> files) throws Exception {
        for (GeneratorAddon addon : addons) {
            if (!addon.enabled(diagram)) continue;
            Map<String, String> contributed = addon.files(contextFor(diagram, prep, files));
            if (contributed == null) continue;
            for (Map.Entry<String, String> e : contributed.entrySet()) {
                if (files.containsKey(e.getKey())) {
                    throw new IllegalStateException(
                            "Addon '" + addon.id() + "' would overwrite already generated file: " + e.getKey());
                }
                files.put(e.getKey(), e.getValue());
            }
        }
    }

    @Override
    public byte[] generateZip(DiagramDto diagram) throws Exception {
        Map<String, String> files = buildProjectFiles(diagram);
        String projectFolder = projectFolderOf(diagram);
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        try (ZipOutputStream zos = new ZipOutputStream(baos)) {
            for (Map.Entry<String, String> file : files.entrySet()) {
                zos.putNextEntry(new ZipEntry(projectFolder + file.getKey()));
                zos.write(file.getValue().getBytes(StandardCharsets.UTF_8));
                zos.closeEntry();
            }
        }
        return baos.toByteArray();
    }

    @Override
    public Map<String, String> generateFullPreview(DiagramDto diagram) throws Exception {
        String projectFolder = projectFolderOf(diagram);
        Map<String, String> preview = new LinkedHashMap<>();
        for (Map.Entry<String, String> file : buildProjectFiles(diagram).entrySet()) {
            preview.put(projectFolder + file.getKey(), file.getValue());
        }
        return preview;
    }

    @Override
    public Map<String, String> generatePreview(DiagramDto diagram, String entityName) throws Exception {
        Prep prep = prepare(diagram);
        Map<String, Object> rootModel = prep.rootModel();
        Map<String, String> preview = new LinkedHashMap<>();

        if ("__PROJECT__".equalsIgnoreCase(entityName)) {
            collectAddonContributions(diagram, prep, rootModel);
            preview.put("application.properties", renderTemplateToString("application.properties.ftl", rootModel));
            preview.put("pom.xml", renderTemplateToString("pom.xml.ftl", rootModel));

            if (diagram.isFeatureEnabled("dockerFile")) {
                String framework = getFrameworkId();
                String projName = diagram.getProjectName();
                preview.put("Dockerfile", DockerFileGenerator.generateDockerfile(framework, projName));
                preview.put("docker-compose", DockerFileGenerator.generateDockerCompose(framework, projName));
                preview.put("GitHub CI", DockerFileGenerator.generateGithubActionsWorkflow(framework, projName));
                preview.put(".env.example", DockerFileGenerator.generateDotEnvExample(framework, projName));
            }

            // Surface addon output in the project preview, keyed by path so it stays readable.
            Map<String, String> addonFiles = new LinkedHashMap<>();
            applyAddons(diagram, prep, addonFiles);
            preview.putAll(addonFiles);
            return preview;
        }

        Map<String, Object> entityModel = null;
        for (Map<String, Object> model : prep.preparedEntities()) {
            if (((String) model.get("name")).equalsIgnoreCase(entityName)) {
                entityModel = model;
                break;
            }
        }
        if (entityModel == null) {
            throw new IllegalArgumentException("Entity not found in diagram: " + entityName);
        }

        preview.put("Entity", renderTemplateToString("Entity.java.ftl", entityModel));
        preview.put("Request DTO", renderTemplateToString("RequestDto.java.ftl", entityModel));
        preview.put("Response DTO", renderTemplateToString("ResponseDto.java.ftl", entityModel));
        preview.put("Mapper", renderTemplateToString("Mapper.java.ftl", entityModel));
        preview.put("Repository", renderTemplateToString("Repository.java.ftl", entityModel));
        preview.put("Service", renderTemplateToString("Service.java.ftl", entityModel));
        preview.put("ServiceImpl", renderTemplateToString("ServiceImpl.java.ftl", entityModel));
        preview.put("Controller", renderTemplateToString("Controller.java.ftl", entityModel));

        @SuppressWarnings("unchecked")
        List<Map<String, Object>> enums = (List<Map<String, Object>>) entityModel.get("enums");
        if (enums != null) {
            for (Map<String, Object> enumData : enums) {
                preview.put("Enum " + enumData.get("enumClassName"), renderTemplateToString("Enum.java.ftl", enumData));
            }
        }

        if (diagram.isFlywayMigration()) {
            preview.put("Flyway SQL", renderTemplateToString("V1__init.sql.ftl", rootModel));
        }

        if (diagram.isGenerateTestStubs()) {
            preview.put("Unit Test", renderTemplateToString("ServiceImplTest.java.ftl", entityModel));
        }

        if (diagram.isFeatureEnabled("dockerFile")) {
            String framework = getFrameworkId();
            String projName = diagram.getProjectName();
            preview.put("Dockerfile", DockerFileGenerator.generateDockerfile(framework, projName));
            preview.put("docker-compose", DockerFileGenerator.generateDockerCompose(framework, projName));
            preview.put("GitHub CI", DockerFileGenerator.generateGithubActionsWorkflow(framework, projName));
            preview.put(".env.example", DockerFileGenerator.generateDotEnvExample(framework, projName));
        }

        return preview;
    }

    private String renderTemplateToString(String templateName, Map<String, Object> model) throws Exception {
        Template template = freemarkerConfig.getTemplate(templateName);
        java.io.StringWriter writer = new java.io.StringWriter();
        template.process(model, writer);
        return writer.toString();
    }

    private Map<String, Object> prepareEntityModel(EntityDto entity, DiagramDto diagram, Map<String, String> entityIdTypes) {
        Map<String, Object> model = new HashMap<>();
        model.put("basePackage", diagram.getBasePackage());
        model.put("projectName", diagram.getProjectName());
        model.put("name", entity.getName());
        model.put("tableName", (entity.getTableName() != null && !entity.getTableName().trim().isEmpty())
                ? entity.getTableName().trim() : toSnakeCase(entity.getName()));
        model.put("softDelete", entity.isSoftDelete());
        model.put("openApiSupport", diagram.isOpenApiSupport());

        // Prepare Attributes
        List<Map<String, Object>> attributesList = new ArrayList<>();
        String primaryKeyName = "id";
        String primaryKeyType = "Long";

        List<Map<String, Object>> enumsList = new ArrayList<>();

        for (AttributeDto attr : entity.getAttributes()) {
            Map<String, Object> attrMap = new HashMap<>();
            attrMap.put("name", attr.getName());
            attrMap.put("type", attr.getType());
            attrMap.put("primaryKey", attr.isPrimaryKey());
            attrMap.put("nullable", attr.isNullable());
            attrMap.put("unique", attr.isUnique());
            attrMap.put("defaultValue", attr.getDefaultValue());
            attrMap.put("columnName", toSnakeCase(attr.getName()));
            attrMap.put("validation", attr.getValidation());

            if (attr.isPrimaryKey()) {
                primaryKeyName = attr.getName();
                primaryKeyType = attr.getType();
            }

            if ("Enum".equalsIgnoreCase(attr.getType())) {
                String enumClassName = entity.getName() + attr.getName().substring(0, 1).toUpperCase() + attr.getName().substring(1);
                attrMap.put("enumClassName", enumClassName);

                Map<String, Object> enumModel = new HashMap<>();
                enumModel.put("basePackage", diagram.getBasePackage());
                enumModel.put("enumClassName", enumClassName);
                enumModel.put("values", attr.getEnumValues());
                enumsList.add(enumModel);
            }

            attributesList.add(attrMap);
        }

        model.put("attributes", attributesList);
        model.put("primaryKeyName", primaryKeyName);
        model.put("primaryKeyType", primaryKeyType);
        model.put("enums", enumsList);

        // Prepare Relationships
        List<Map<String, Object>> relationsList = new ArrayList<>();
        Set<String> relatedReposSet = new HashSet<>();
        List<Map<String, Object>> relationRepositoriesList = new ArrayList<>();
        List<String> relationshipFields = new ArrayList<>();

        if (diagram.getRelationships() != null) {
            for (RelationshipDto rel : diagram.getRelationships()) {
                boolean isFrom = rel.getFrom().equalsIgnoreCase(entity.getName());
                boolean isTo = rel.getTo().equalsIgnoreCase(entity.getName());

                if (!isFrom && !isTo) {
                    continue;
                }

                Map<String, Object> relMap = new HashMap<>();
                String targetType;
                String fieldName;
                String relationType = rel.getType();
                boolean isOwner = false;
                String mappedBy = null;
                String otherFieldName = null;
                boolean isBidirectional = rel.getToField() != null && !rel.getToField().trim().isEmpty();

                boolean fromNullable = rel.getFromNullable() == null || rel.getFromNullable();
                boolean toNullable = rel.getToNullable() == null || rel.getToNullable();
                boolean isNullable = true;

                List<String> cascadeTypes = new ArrayList<>();
                if (rel.getCascade() != null && !rel.getCascade().isEmpty()) {
                    for (String cas : rel.getCascade()) {
                        cascadeTypes.add(cas.toUpperCase());
                    }
                } else {
                    cascadeTypes.add("ALL"); // Default cascade
                }

                if (isFrom) {
                    String actualTo = rel.getTo();
                    for (EntityDto e : diagram.getEntities()) {
                        if (e.getName().equalsIgnoreCase(rel.getTo())) {
                            actualTo = e.getName();
                            break;
                        }
                    }
                    targetType = actualTo;
                    fieldName = rel.getFromField();
                    otherFieldName = isBidirectional ? rel.getToField() : null;
                    isNullable = fromNullable;

                    if ("ONE_TO_ONE".equalsIgnoreCase(relationType)) {
                        isOwner = true;
                        mappedBy = null;
                    } else if ("MANY_TO_ONE".equalsIgnoreCase(relationType)) {
                        isOwner = true;
                        mappedBy = null;
                    } else if ("ONE_TO_MANY".equalsIgnoreCase(relationType)) {
                        isOwner = false;
                        mappedBy = rel.getToField();
                    } else if ("MANY_TO_MANY".equalsIgnoreCase(relationType)) {
                        isOwner = true; // 'from' owns the MANY_TO_MANY by default
                        mappedBy = null;
                    }
                } else {
                    // isTo is true
                    String actualFrom = rel.getFrom();
                    for (EntityDto e : diagram.getEntities()) {
                        if (e.getName().equalsIgnoreCase(rel.getFrom())) {
                            actualFrom = e.getName();
                            break;
                        }
                    }
                    targetType = actualFrom;
                    fieldName = rel.getToField();
                    otherFieldName = rel.getFromField();
                    isNullable = toNullable;

                    // Swap relation types for target perspective
                    if ("ONE_TO_ONE".equalsIgnoreCase(relationType)) {
                        isOwner = false;
                        mappedBy = rel.getFromField();
                    } else if ("MANY_TO_ONE".equalsIgnoreCase(relationType)) {
                        // MANY_TO_ONE from U to V means V is ONE_TO_MANY to U
                        relationType = "ONE_TO_MANY";
                        isOwner = false;
                        mappedBy = rel.getFromField();
                    } else if ("ONE_TO_MANY".equalsIgnoreCase(relationType)) {
                        // ONE_TO_MANY from U to V means V is MANY_TO_ONE to U
                        relationType = "MANY_TO_ONE";
                        isOwner = true;
                        mappedBy = null;
                    } else if ("MANY_TO_MANY".equalsIgnoreCase(relationType)) {
                        isOwner = false;
                        mappedBy = rel.getFromField();
                    }
                }

                // If not bidirectional and we are on the 'to' side, skip generating the field!
                if (!isBidirectional && isTo) {
                    continue;
                }

                relMap.put("relationType", relationType);
                relMap.put("targetType", targetType);
                relMap.put("fieldName", fieldName);
                relMap.put("targetIdType", entityIdTypes.getOrDefault(targetType, "Long"));
                relMap.put("owner", isOwner);
                relMap.put("mappedBy", mappedBy);
                relMap.put("otherFieldName", otherFieldName);
                relMap.put("nullable", isNullable);
                relMap.put("cascadeTypes", cascadeTypes);
                relMap.put("targetRepositoryName", targetType + "Repository");

                // Database Column Names for Join
                relMap.put("joinColumnName", toSnakeCase(fieldName) + "_id");
                relMap.put("inverseJoinColumnName", toSnakeCase(targetType) + "_id");
                
                String joinTableOverride = rel.getJoinTable();
                relMap.put("joinTableName", (joinTableOverride != null && !joinTableOverride.trim().isEmpty())
                        ? joinTableOverride.trim() : toSnakeCase(rel.getFrom()) + "_" + toSnakeCase(rel.getTo()));

                relationsList.add(relMap);
                relationshipFields.add(fieldName);

                // Add repository dependency for injection
                if (!relatedReposSet.contains(targetType)) {
                    relatedReposSet.add(targetType);
                    Map<String, Object> repoMap = new HashMap<>();
                    repoMap.put("repositoryType", targetType + "Repository");
                    repoMap.put("repositoryName", targetType.substring(0, 1).toLowerCase() + targetType.substring(1) + "Repository");
                    repoMap.put("entityType", targetType);
                    relationRepositoriesList.add(repoMap);
                }
            }
        }

        model.put("diagramEntities", diagram.getEntities());
        model.put("relations", relationsList);
        model.put("relationRepositories", relationRepositoriesList);
        model.put("relationshipFields", relationshipFields);

        return model;
    }

    private String toSnakeCase(String str) {
        if (str == null) return "";
        return str.replaceAll("([a-z])([A-Z])", "$1_$2").toLowerCase();
    }
}
