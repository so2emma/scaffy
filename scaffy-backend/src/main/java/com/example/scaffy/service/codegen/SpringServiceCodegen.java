package com.example.scaffy.service.codegen;

import com.example.scaffy.model.*;
import com.example.scaffy.service.codegen.SpringServiceSupportEmitter.ServiceUsageSummary;

import java.util.*;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static com.example.scaffy.service.codegen.SpringServiceSupportEmitter.*;

/**
 * Compiles {@link DiagramDto#getServices()} into idiomatic, strictly typed Spring Boot
 * {@code Repository}, {@code Service}, {@code ServiceImpl}, {@code Controller}, custom DTOs,
 * minimal on-demand support classes, and Mockito unit tests.
 */
public final class SpringServiceCodegen {

    private static final Pattern PLACEHOLDER_RE = Pattern.compile("\\{\\{\\s*([^{}]+?)\\s*\\}\\}");
    private static final Pattern SINGLE_PLACEHOLDER_RE = Pattern.compile("^\\{\\{\\s*([^{}]+?)\\s*\\}\\}$");

    private SpringServiceCodegen() {}

    public record GeneratedServicesResult(
            Map<String, String> files,
            ServiceUsageSummary usage
    ) {}

    private record EntityMeta(
            EntityDto dto,
            String name,
            String pkName,
            String pkType,
            boolean softDelete,
            Map<String, AttributeDto> attrsByName,
            Map<String, String> attrJavaTypes,
            Map<String, Set<String>> enumValuesByAttr,
            List<RelationMeta> relations,
            Map<String, RelationMeta> relationsByField
    ) {}

    private record RelationMeta(
            String fieldName,
            String relationType,
            String targetType,
            String targetIdType,
            boolean owner,
            String otherFieldName,
            boolean isCollection
    ) {}

    private record StateMachineMeta(
            StateMachineSpecDto spec,
            String className,
            String fieldName,
            String enumType,
            Set<String> validValues
    ) {}

    private record VarType(
            String javaType,
            String entityName,
            boolean isDto,
            boolean isList,
            boolean isPage,
            Map<String, String> customFields
    ) {
        static VarType simple(String javaType) {
            return new VarType(javaType, null, false, false, false, Map.of());
        }
        static VarType entity(String entityName) {
            return new VarType(entityName, entityName, false, false, false, Map.of());
        }
        static VarType entityDto(String dtoType, String entityName) {
            return new VarType(dtoType, entityName, true, false, false, Map.of());
        }
        static VarType customDto(String dtoType, Map<String, String> fields) {
            return new VarType(dtoType, null, true, false, false, fields);
        }
        static VarType listOf(String elementType, String entityName) {
            return new VarType("List<" + elementType + ">", entityName, false, true, false, Map.of());
        }
        static VarType pageOf(String elementType, String entityName) {
            return new VarType("Page<" + elementType + ">", entityName, false, false, true, Map.of());
        }
        static VarType httpResult() {
            return new VarType("ExternalHttpClient.HttpResult", null, false, false, false, Map.of());
        }
    }

    private record TypedExpr(String code, VarType type, boolean isLiteral, String rawLiteral) {}

    public static GeneratedServicesResult generate(
            DiagramDto diagram,
            List<Map<String, Object>> preparedEntities,
            String packagePath,
            String testServicePath
    ) {
        String pkg = diagram.getBasePackage();
        ServiceUsageSummary usage = SpringServiceSupportEmitter.analyze(diagram);
        Map<String, String> files = new LinkedHashMap<>();

        Map<String, EntityMeta> entityMetas = buildEntityMetas(diagram, preparedEntities);
        Map<String, StateMachineMeta> stateMachines = buildStateMachines(diagram, entityMetas);

        // 1. Emit repositories (adding JpaSpecificationExecutor when filtered queries target the entity)
        for (EntityDto ent : diagram.getEntities()) {
            EntityMeta meta = entityMetas.get(ent.getName());
            boolean needsSpec = usage.specificationEntities().contains(ent.getName());
            files.put(packagePath + "repository/" + ent.getName() + "Repository.java",
                    emitRepository(pkg, meta, needsSpec));
        }

        // 2. Index services & operations by ID so service.call steps resolve cleanly
        List<ServiceSpecDto> allServices = diagram.getServices() != null ? diagram.getServices() : List.of();
        Map<String, ServiceSpecDto> serviceById = new LinkedHashMap<>();
        Map<String, ServiceOperationSpecDto> opById = new LinkedHashMap<>();
        Map<String, String> serviceClassById = new LinkedHashMap<>();
        for (ServiceSpecDto svc : allServices) {
            if (svc == null || svc.getId() == null) continue;
            String svcClass = resolveServiceClassName(svc);
            serviceById.put(svc.getId(), svc);
            serviceClassById.put(svc.getId(), svcClass);
            if (svc.getOperations() != null) {
                for (ServiceOperationSpecDto op : svc.getOperations()) {
                    if (op != null && op.getId() != null) opById.put(op.getId(), op);
                }
            }
        }

        // Track which state machines are actually referenced so unused ones aren't emitted
        Set<String> usedStateMachineIds = new LinkedHashSet<>();

        // 3. Emit each enabled service (entity-backed or standalone)
        Set<String> handledEntities = new HashSet<>();
        for (ServiceSpecDto svc : allServices) {
            if (svc == null) continue;
            boolean isEntitySvc = "entity".equalsIgnoreCase(svc.getKind()) && svc.getEntityName() != null;
            if (isEntitySvc) {
                handledEntities.add(svc.getEntityName());
            }
            if (!svc.isEnabled()) {
                // Disabled entity service: skip Service/ServiceImpl/Controller/Test cleanly!
                continue;
            }
            EntityMeta boundEntity = isEntitySvc ? entityMetas.get(svc.getEntityName()) : null;
            if (isEntitySvc && boundEntity == null) continue;

            List<ServiceOperationSpecDto> ops = activeOperations(svc);
            if (ops.isEmpty() && !isEntitySvc) continue;

            ServiceCompileResult compiled = compileService(
                    diagram, pkg, svc, boundEntity, ops,
                    entityMetas, stateMachines, serviceById, opById, serviceClassById
            );
            if (entityMetas.containsKey("Page")) {
                compiled.interfaceCode = qualifyPagination(compiled.interfaceCode, pkg);
                compiled.implCode = qualifyPagination(compiled.implCode, pkg);
                compiled.controllerCode = qualifyPagination(compiled.controllerCode, pkg);
                compiled.testCode = qualifyPagination(compiled.testCode, pkg);
            }
            usedStateMachineIds.addAll(compiled.usedStateMachineIds);

            for (Map.Entry<String, String> dtoEntry : compiled.customDtos.entrySet()) {
                files.put(packagePath + "dto/" + dtoEntry.getKey() + ".java", dtoEntry.getValue());
            }

            files.put(packagePath + "service/" + compiled.serviceClassName + ".java", compiled.interfaceCode);
            files.put(packagePath + "service/impl/" + compiled.implClassName + ".java", compiled.implCode);

            if (compiled.controllerCode != null) {
                files.put(packagePath + "controller/" + compiled.controllerClassName + ".java", compiled.controllerCode);
            }
            if (compiled.webhookControllerCode != null) {
                files.put(packagePath + "controller/" + compiled.webhookControllerClassName + ".java", compiled.webhookControllerCode);
            }
            if (diagram.isGenerateTestStubs() && compiled.testCode != null) {
                files.put(testServicePath + compiled.implClassName + "Test.java", compiled.testCode);
            }
        }

        // 4. Conditional support classes (strictly on demand)
        if (usage.usesBusinessException()) {
            files.put(packagePath + "exception/BusinessException.java", emitBusinessException(pkg));
        }
        if (usage.usesHttp()) {
            files.put(packagePath + "service/support/ExternalHttpClient.java", emitExternalHttpClient(pkg));
        }
        if (usage.usesMail()) {
            files.put(packagePath + "service/support/EmailService.java", emitEmailService(pkg));
        }
        if (usage.usesWebhookSecrets()) {
            files.put(packagePath + "service/support/ServiceWebhookProperties.java", emitWebhookProperties(pkg));
        }
        if (usage.usesEntityEvents() && !usage.entityEventHooks().isEmpty()) {
            files.put(packagePath + "service/support/ServiceEventDispatcher.java",
                    emitEventDispatcher(pkg, usage.entityEventHooks()));
        }
        if (usage.usesScheduling()) {
            files.put(packagePath + "config/SchedulingConfig.java", emitSchedulingConfig(pkg));
        }
        if (usage.usesBackgroundJobs()) {
            files.put(packagePath + "config/AsyncConfig.java", emitAsyncConfig(pkg));
            files.putAll(emitBackgroundJobSupport(pkg, packagePath));
        }
        for (String smId : usedStateMachineIds) {
            StateMachineMeta sm = stateMachines.get(smId);
            if (sm != null) {
                files.put(packagePath + "service/statemachine/" + sm.className + ".java",
                        emitStateMachineBean(pkg, sm.className, sm.enumType, sm.spec, sm.validValues));
            }
        }

        return new GeneratedServicesResult(files, usage);
    }

    // ───────────────────────── Entity & State Machine Metadata ─────────────────────────

    private static Map<String, EntityMeta> buildEntityMetas(DiagramDto diagram, List<Map<String, Object>> preparedEntities) {
        Map<String, EntityMeta> map = new LinkedHashMap<>();
        List<EntityDto> entities = diagram.getEntities() != null ? diagram.getEntities() : List.of();
        for (int i = 0; i < entities.size(); i++) {
            EntityDto ent = entities.get(i);
            Map<String, Object> prep = i < preparedEntities.size() ? preparedEntities.get(i) : Map.of();

            String pkName = (String) prep.getOrDefault("primaryKeyName", "id");
            String pkType = (String) prep.getOrDefault("primaryKeyType", "Long");

            Map<String, AttributeDto> attrsByName = new LinkedHashMap<>();
            Map<String, String> attrJavaTypes = new LinkedHashMap<>();
            Map<String, Set<String>> enumValues = new LinkedHashMap<>();

            if (ent.getAttributes() != null) {
                for (AttributeDto a : ent.getAttributes()) {
                    attrsByName.put(a.getName(), a);
                    if ("Enum".equalsIgnoreCase(a.getType())) {
                        String enumClass = ent.getName() + cap(a.getName());
                        attrJavaTypes.put(a.getName(), enumClass);
                        Set<String> vals = new LinkedHashSet<>();
                        if (a.getEnumValues() != null) {
                            for (String ev : a.getEnumValues()) {
                                if (ev != null && !ev.isBlank()) vals.add(ev.trim());
                            }
                        }
                        enumValues.put(a.getName(), vals);
                    } else {
                        attrJavaTypes.put(a.getName(), a.getType());
                    }
                }
            }

            List<RelationMeta> rels = new ArrayList<>();
            Map<String, RelationMeta> relsByField = new LinkedHashMap<>();
            @SuppressWarnings("unchecked")
            List<Map<String, Object>> rawRels = prep.get("relations") instanceof List<?> l
                    ? (List<Map<String, Object>>) l : List.of();
            for (Map<String, Object> r : rawRels) {
                String rt = str(r.get("relationType"));
                String fieldName = str(r.get("fieldName"));
                boolean isColl = "ONE_TO_MANY".equals(rt) || "MANY_TO_MANY".equals(rt);
                RelationMeta rm = new RelationMeta(
                        fieldName,
                        rt,
                        str(r.get("targetType")),
                        str(r.get("targetIdType")).isEmpty() ? "Long" : str(r.get("targetIdType")),
                        Boolean.TRUE.equals(r.get("owner")),
                        r.get("otherFieldName") != null ? String.valueOf(r.get("otherFieldName")) : null,
                        isColl
                );
                rels.add(rm);
                relsByField.put(fieldName, rm);
            }

            map.put(ent.getName(), new EntityMeta(
                    ent, ent.getName(), pkName, pkType, ent.isSoftDelete(),
                    attrsByName, attrJavaTypes, enumValues, rels, relsByField
            ));
        }
        return map;
    }

    private static Map<String, StateMachineMeta> buildStateMachines(DiagramDto diagram, Map<String, EntityMeta> entityMetas) {
        Map<String, StateMachineMeta> map = new LinkedHashMap<>();
        Set<String> usedNames = new HashSet<>();
        if (diagram.getStateMachines() == null) return map;
        for (StateMachineSpecDto sm : diagram.getStateMachines()) {
            if (sm == null || sm.getId() == null || sm.getEntity() == null || sm.getField() == null) continue;
            EntityMeta ent = entityMetas.get(sm.getEntity());
            if (ent == null) continue;
            AttributeDto attr = ent.attrsByName.get(sm.getField());
            if (attr == null || !"Enum".equalsIgnoreCase(attr.getType())) continue;
            String enumType = ent.attrJavaTypes.get(sm.getField());
            Set<String> validVals = ent.enumValuesByAttr.getOrDefault(sm.getField(), Set.of());
            String base = ent.name + cap(sm.getField()) + "StateMachine";
            String cls = base;
            int n = 2;
            while (!usedNames.add(cls)) cls = base + (n++);
            map.put(sm.getId(), new StateMachineMeta(sm, cls, uncap(cls), enumType, validVals));
        }
        return map;
    }

    private static String emitRepository(String pkg, EntityMeta meta, boolean needsSpec) {
        StringBuilder imports = new StringBuilder();
        imports.append("import ").append(pkg).append(".entity.").append(meta.name).append(";\n");
        imports.append("import org.springframework.data.jpa.repository.JpaRepository;\n");
        if (needsSpec) {
            imports.append("import org.springframework.data.jpa.repository.JpaSpecificationExecutor;\n");
        }
        imports.append("import org.springframework.stereotype.Repository;\n");
        if ("UUID".equals(meta.pkType)) {
            imports.append("import java.util.UUID;\n");
        }
        String ext = needsSpec
                ? "JpaRepository<" + meta.name + ", " + meta.pkType + ">, JpaSpecificationExecutor<" + meta.name + ">"
                : "JpaRepository<" + meta.name + ", " + meta.pkType + ">";
        return """
                package %s.repository;

                %s
                @Repository
                public interface %sRepository extends %s {
                }
                """.formatted(pkg, imports.toString(), meta.name, ext);
    }

    // ───────────────────────── Service Compilation ─────────────────────────

    private static class ServiceCompileResult {
        String serviceClassName;
        String implClassName;
        String controllerClassName;
        String webhookControllerClassName;
        String interfaceCode;
        String implCode;
        String controllerCode;
        String webhookControllerCode;
        String testCode;
        Map<String, String> customDtos = new LinkedHashMap<>();
        Set<String> usedStateMachineIds = new LinkedHashSet<>();
    }

    private record ResolvedOp(
            ServiceOperationSpecDto spec,
            String methodName,
            String returnType,
            List<ServiceOperationSpecDto.MethodParamDto> params,
            String customDtoName,
            Map<String, String> customDtoFields,
            boolean untouchedCrud
    ) {}

    private static String resolveServiceClassName(ServiceSpecDto svc) {
        String base = sanitizeClassName(svc.getName(), svc.getEntityName() != null ? svc.getEntityName() + "Service" : "AppService");
        return base.endsWith("Service") ? base : base + "Service";
    }

    private static String resolveControllerBaseName(ServiceSpecDto svc, String serviceClassName) {
        if ("entity".equalsIgnoreCase(svc.getKind()) && svc.getEntityName() != null && !svc.getEntityName().isBlank()) {
            return svc.getEntityName();
        }
        return serviceClassName.endsWith("Service")
                ? serviceClassName.substring(0, serviceClassName.length() - "Service".length())
                : serviceClassName;
    }

    private static ServiceCompileResult compileService(
            DiagramDto diagram,
            String pkg,
            ServiceSpecDto svc,
            EntityMeta boundEntity,
            List<ServiceOperationSpecDto> ops,
            Map<String, EntityMeta> entityMetas,
            Map<String, StateMachineMeta> stateMachines,
            Map<String, ServiceSpecDto> serviceById,
            Map<String, ServiceOperationSpecDto> opById,
            Map<String, String> serviceClassById
    ) {
        ServiceCompileResult out = new ServiceCompileResult();
        out.serviceClassName = resolveServiceClassName(svc);
        out.implClassName = out.serviceClassName + "Impl";
        String ctrlBase = resolveControllerBaseName(svc, out.serviceClassName);
        out.controllerClassName = ctrlBase + "Controller";
        out.webhookControllerClassName = ctrlBase + "WebhookController";

        // Resolve signatures & custom DTOs for every active operation
        List<ResolvedOp> resolvedOps = new ArrayList<>();
        Set<String> usedMethodNames = new HashSet<>();
        for (ServiceOperationSpecDto op : ops) {
            String baseName = sanitizeMethodName(op.getMethodName(), op.getName());
            String mName = baseName;
            int idx = 2;
            while (!usedMethodNames.add(mName)) mName = baseName + (idx++);

            String retType = resolveReturnType(op, boundEntity);
            List<ServiceOperationSpecDto.MethodParamDto> params = resolveParams(op, boundEntity);

            String customDtoName = null;
            Map<String, String> customDtoFields = new LinkedHashMap<>();
            if (op.getCustomInputFields() != null && !op.getCustomInputFields().isEmpty()) {
                customDtoName = resolveCustomDtoName(ctrlBase, mName, params);
                for (ServiceOperationSpecDto.CustomDtoFieldDto f : op.getCustomInputFields()) {
                    if (f != null && f.getName() != null && !f.getName().isBlank()) {
                        customDtoFields.put(sanitizeIdentifier(f.getName()), normalizeSimpleType(f.getType()));
                    }
                }
                out.customDtos.put(customDtoName, emitCustomRequestDto(pkg, customDtoName, op.getCustomInputFields()));
                // Ensure a body param exists pointing to this custom DTO
                boolean hasBody = false;
                List<ServiceOperationSpecDto.MethodParamDto> updatedParams = new ArrayList<>();
                for (ServiceOperationSpecDto.MethodParamDto p : params) {
                    if ("body".equalsIgnoreCase(p.getSource())) {
                        hasBody = true;
                        updatedParams.add(new ServiceOperationSpecDto.MethodParamDto(
                                sanitizeIdentifier(p.getName()), customDtoName, "body", p.isRequired()));
                    } else {
                        updatedParams.add(p);
                    }
                }
                if (!hasBody) {
                    updatedParams.add(new ServiceOperationSpecDto.MethodParamDto("request", customDtoName, "body", true));
                }
                params = updatedParams;
            }

            boolean untouchedCrud = boundEntity != null
                    && op.getCrudRole() != null
                    && !op.isCustomized();
            resolvedOps.add(new ResolvedOp(op, mName, retType, params, customDtoName, customDtoFields, untouchedCrud));
        }

        // Dependencies accumulated across all methods of this ServiceImpl
        Set<String> injectedRepos = new LinkedHashSet<>();
        Set<String> injectedMappers = new LinkedHashSet<>();
        Set<String> injectedPeerServices = new LinkedHashSet<>();
        Set<String> injectedStateMachines = new LinkedHashSet<>();
        boolean[] flags = new boolean[4]; // [0]=needsResolveRels, [1]=usesHttp, [2]=usesMail, [3]=usesNotFound
        Set<String> implImports = new TreeSet<>();
        implImports.add(pkg + ".service." + out.serviceClassName);
        implImports.add("lombok.RequiredArgsConstructor");
        implImports.add("org.springframework.stereotype.Service");
        implImports.add("org.springframework.transaction.annotation.Transactional");

        if (boundEntity != null) {
            // Standard entity services can always use their own repo & mapper if needed by ops
            for (ResolvedOp ro : resolvedOps) {
                if (ro.untouchedCrud) {
                    injectedRepos.add(boundEntity.name);
                    if (!"delete".equals(ro.spec.getCrudRole())) {
                        injectedMappers.add(boundEntity.name);
                    }
                    if ("create".equals(ro.spec.getCrudRole()) || "update".equals(ro.spec.getCrudRole())) {
                        flags[0] = true;
                    }
                }
            }
        }

        List<String> methodBlocks = new ArrayList<>();
        for (ResolvedOp ro : resolvedOps) {
            String block = compileOperationMethod(
                    pkg, svc, boundEntity, ro,
                    entityMetas, stateMachines, serviceById, opById, serviceClassById,
                    injectedRepos, injectedMappers, injectedPeerServices, injectedStateMachines,
                    out.usedStateMachineIds, implImports, flags
            );
            methodBlocks.add(block);
        }

        // If resolveRelationships is needed on boundEntity, inject relation repositories
        if (flags[0] && boundEntity != null) {
            for (RelationMeta rel : boundEntity.relations) {
                boolean needed = (("ONE_TO_ONE".equals(rel.relationType) || "MANY_TO_ONE".equals(rel.relationType)
                        || "MANY_TO_MANY".equals(rel.relationType)) && rel.owner)
                        || "ONE_TO_MANY".equals(rel.relationType);
                if (needed) {
                    injectedRepos.add(rel.targetType);
                    implImports.add(pkg + ".entity." + rel.targetType);
                    if ("ONE_TO_ONE".equals(rel.relationType) || "MANY_TO_ONE".equals(rel.relationType)) {
                        flags[3] = true;
                    }
                    if ("ONE_TO_MANY".equals(rel.relationType) || "MANY_TO_MANY".equals(rel.relationType)) {
                        implImports.add("java.util.ArrayList");
                        implImports.add("java.util.List");
                    }
                }
            }
        }

        // Emit Service Interface
        out.interfaceCode = emitServiceInterface(pkg, out.serviceClassName, resolvedOps, entityMetas, out.customDtos.keySet());

        // Emit ServiceImpl
        if (flags[3]) implImports.add(pkg + ".exception.ResourceNotFoundException");
        for (String repoEnt : injectedRepos) {
            implImports.add(pkg + ".repository." + repoEnt + "Repository");
            implImports.add(pkg + ".entity." + repoEnt);
        }
        for (String mapEnt : injectedMappers) {
            implImports.add(pkg + ".mapper." + mapEnt + "Mapper");
            implImports.add(pkg + ".dto." + mapEnt + "RequestDto");
            implImports.add(pkg + ".dto." + mapEnt + "ResponseDto");
        }
        for (String peer : injectedPeerServices) {
            implImports.add(pkg + ".service." + peer);
        }
        for (String smClass : injectedStateMachines) {
            implImports.add(pkg + ".service.statemachine." + smClass);
        }
        if (flags[1]) implImports.add(pkg + ".service.support.ExternalHttpClient");
        if (flags[2]) implImports.add(pkg + ".service.support.EmailService");

        StringBuilder fieldsSb = new StringBuilder();
        for (String repoEnt : injectedRepos) {
            fieldsSb.append("    private final ").append(repoEnt).append("Repository ").append(uncap(repoEnt)).append("Repository;\n");
        }
        for (String mapEnt : injectedMappers) {
            fieldsSb.append("    private final ").append(mapEnt).append("Mapper ").append(uncap(mapEnt)).append("Mapper;\n");
        }
        for (String peer : injectedPeerServices) {
            fieldsSb.append("    private final ").append(peer).append(" ").append(uncap(peer)).append(";\n");
        }
        for (String smClass : injectedStateMachines) {
            fieldsSb.append("    private final ").append(smClass).append(" ").append(uncap(smClass)).append(";\n");
        }
        if (flags[1]) fieldsSb.append("    private final ExternalHttpClient externalHttpClient;\n");
        if (flags[2]) fieldsSb.append("    private final EmailService emailService;\n");

        String resolveRelsMethod = (flags[0] && boundEntity != null)
                ? emitResolveRelationshipsMethod(boundEntity)
                : "";

        // Ensure parameter & return type imports are present on impl
        for (ResolvedOp ro : resolvedOps) {
            addTypeImports(implImports, pkg, ro.returnType, entityMetas, out.customDtos.keySet());
            for (ServiceOperationSpecDto.MethodParamDto p : ro.params) {
                addTypeImports(implImports, pkg, p.getType(), entityMetas, out.customDtos.keySet());
            }
        }

        StringBuilder impBlock = new StringBuilder();
        for (String i : implImports) impBlock.append("import ").append(i).append(";\n");

        out.implCode = """
                package %s.service.impl;

                %s
                @Service
                @RequiredArgsConstructor
                @Transactional
                public class %s implements %s {

                %s
                %s%s}
                """.formatted(
                pkg,
                impBlock.toString(),
                out.implClassName,
                out.serviceClassName,
                fieldsSb.toString(),
                String.join("\n", methodBlocks),
                resolveRelsMethod
        );

        // Emit REST Controller (only if at least one REST operation is active)
        List<ResolvedOp> restOps = resolvedOps.stream()
                .filter(ro -> ro.spec.getExposure() != null && "rest".equalsIgnoreCase(ro.spec.getExposure().getKind()))
                .toList();
        if (!restOps.isEmpty()) {
            out.controllerCode = emitRestController(
                    diagram, pkg, svc, out.serviceClassName, out.controllerClassName,
                    boundEntity, restOps, entityMetas, out.customDtos.keySet());
        }

        // Emit Webhook Controller (only if at least one Webhook operation is active)
        List<ResolvedOp> webhookOps = resolvedOps.stream()
                .filter(ro -> ro.spec.getExposure() != null && "webhook".equalsIgnoreCase(ro.spec.getExposure().getKind()))
                .toList();
        if (!webhookOps.isEmpty()) {
            out.webhookControllerCode = emitWebhookController(
                    pkg, svc, out.serviceClassName, out.webhookControllerClassName,
                    webhookOps, entityMetas, out.customDtos.keySet());
        }

        // Emit Mockito Unit Test (if enabled)
        if (diagram.isGenerateTestStubs()) {
            out.testCode = emitServiceImplTest(
                    pkg, out.serviceClassName, out.implClassName, boundEntity, resolvedOps,
                    injectedRepos, injectedMappers, injectedPeerServices, injectedStateMachines,
                    flags[1], flags[2]
            );
        }

        return out;
    }

    private static String emitServiceInterface(
            String pkg,
            String serviceClassName,
            List<ResolvedOp> ops,
            Map<String, EntityMeta> entityMetas,
            Set<String> customDtos
    ) {
        Set<String> imports = new TreeSet<>();
        StringBuilder methods = new StringBuilder();
        for (ResolvedOp ro : ops) {
            addTypeImports(imports, pkg, ro.returnType, entityMetas, customDtos);
            StringBuilder paramList = new StringBuilder();
            for (int i = 0; i < ro.params.size(); i++) {
                ServiceOperationSpecDto.MethodParamDto p = ro.params.get(i);
                addTypeImports(imports, pkg, p.getType(), entityMetas, customDtos);
                if (i > 0) paramList.append(", ");
                paramList.append(p.getType()).append(" ").append(sanitizeIdentifier(p.getName()));
            }
            if (ro.spec.getDescription() != null && !ro.spec.getDescription().isBlank()) {
                methods.append("    /** ").append(escapeJavadoc(ro.spec.getDescription())).append(" */\n");
            }
            methods.append("    ").append(ro.returnType).append(" ").append(ro.methodName)
                    .append("(").append(paramList).append(");\n\n");
        }
        StringBuilder impStr = new StringBuilder();
        for (String i : imports) impStr.append("import ").append(i).append(";\n");

        return """
                package %s.service;

                %s
                public interface %s {

                %s}
                """.formatted(pkg, impStr.toString(), serviceClassName, methods.toString());
    }

    private static String emitResolveRelationshipsMethod(EntityMeta ent) {
        StringBuilder body = new StringBuilder();
        for (RelationMeta rel : ent.relations) {
            String targetRepo = uncap(rel.targetType) + "Repository";
            if (("ONE_TO_ONE".equals(rel.relationType) || "MANY_TO_ONE".equals(rel.relationType)) && rel.owner) {
                body.append("        if (dto.get").append(cap(rel.fieldName)).append("Id() != null) {\n")
                        .append("            ").append(rel.targetType).append(" relEntity = ").append(targetRepo)
                        .append(".findById(dto.get").append(cap(rel.fieldName)).append("Id())\n")
                        .append("                    .orElseThrow(() -> new ResourceNotFoundException(\"")
                        .append(rel.targetType).append("\", dto.get").append(cap(rel.fieldName)).append("Id()));\n")
                        .append("            entity.set").append(cap(rel.fieldName)).append("(relEntity);\n")
                        .append("        } else {\n")
                        .append("            entity.set").append(cap(rel.fieldName)).append("(null);\n")
                        .append("        }\n");
            } else if ("MANY_TO_MANY".equals(rel.relationType) && rel.owner) {
                body.append("        if (dto.get").append(cap(rel.fieldName)).append("Ids() != null && !dto.get")
                        .append(cap(rel.fieldName)).append("Ids().isEmpty()) {\n")
                        .append("            List<").append(rel.targetType).append("> relEntities = ").append(targetRepo)
                        .append(".findAllById(dto.get").append(cap(rel.fieldName)).append("Ids());\n")
                        .append("            entity.set").append(cap(rel.fieldName)).append("(relEntities);\n")
                        .append("        } else {\n")
                        .append("            entity.set").append(cap(rel.fieldName)).append("(new ArrayList<>());\n")
                        .append("        }\n");
            } else if ("ONE_TO_MANY".equals(rel.relationType)) {
                body.append("        if (dto.get").append(cap(rel.fieldName)).append("Ids() != null && !dto.get")
                        .append(cap(rel.fieldName)).append("Ids().isEmpty()) {\n")
                        .append("            List<").append(rel.targetType).append("> relEntities = ").append(targetRepo)
                        .append(".findAllById(dto.get").append(cap(rel.fieldName)).append("Ids());\n");
                if (rel.otherFieldName != null && !rel.otherFieldName.isBlank()) {
                    body.append("            for (").append(rel.targetType).append(" child : relEntities) {\n")
                            .append("                child.set").append(cap(rel.otherFieldName)).append("(entity);\n")
                            .append("            }\n");
                }
                body.append("            entity.set").append(cap(rel.fieldName)).append("(relEntities);\n")
                        .append("        } else {\n")
                        .append("            entity.set").append(cap(rel.fieldName)).append("(new ArrayList<>());\n")
                        .append("        }\n");
            }
        }
        return "\n    private void resolveRelationships(" + ent.name + "RequestDto dto, " + ent.name + " entity) {\n"
                + body
                + "    }\n";
    }

    // ───────────────────────── Operation Body Compiler ─────────────────────────

    private static String compileOperationMethod(
            String pkg,
            ServiceSpecDto svc,
            EntityMeta boundEntity,
            ResolvedOp ro,
            Map<String, EntityMeta> entityMetas,
            Map<String, StateMachineMeta> stateMachines,
            Map<String, ServiceSpecDto> serviceById,
            Map<String, ServiceOperationSpecDto> opById,
            Map<String, String> serviceClassById,
            Set<String> injectedRepos,
            Set<String> injectedMappers,
            Set<String> injectedPeerServices,
            Set<String> injectedStateMachines,
            Set<String> usedStateMachineIds,
            Set<String> implImports,
            boolean[] flags
    ) {
        StringBuilder annotations = new StringBuilder();
        annotations.append("    @Override\n");
        ServiceOperationSpecDto.OperationExposureDto exp = ro.spec.getExposure();
        if (exp != null && "schedule".equalsIgnoreCase(exp.getKind())) {
            implImports.add("org.springframework.scheduling.annotation.Scheduled");
            String cron = exp.getCron() != null && !exp.getCron().isBlank() ? exp.getCron().trim() : "0 0 9 * * *";
            annotations.append("    @Scheduled(cron = ").append(jstr(cron)).append(")\n");
        }
        if (exp != null && "entityEvent".equalsIgnoreCase(exp.getKind())) {
            implImports.add("org.springframework.transaction.annotation.Propagation");
            annotations.append("    @Transactional(propagation = Propagation.REQUIRES_NEW)\n");
        } else if (ro.spec.isReadOnly()) {
            annotations.append("    @Transactional(readOnly = true)\n");
        }

        StringBuilder paramList = new StringBuilder();
        for (int i = 0; i < ro.params.size(); i++) {
            ServiceOperationSpecDto.MethodParamDto p = ro.params.get(i);
            if (i > 0) paramList.append(", ");
            paramList.append(p.getType()).append(" ").append(sanitizeIdentifier(p.getName()));
        }

        String header = annotations + "    public " + ro.returnType + " " + ro.methodName + "(" + paramList + ") {\n";

        // Fast path: untouched auto-scaffolded CRUD produces canonical clean Spring Boot code
        if (ro.untouchedCrud && boundEntity != null) {
            String body = compileUntouchedCrudBody(
                    boundEntity, ro.spec.getCrudRole(), stateMachines,
                    injectedStateMachines, usedStateMachineIds, implImports, flags
            );
            return header + body + "    }\n";
        }

        // Full visual flow compilation for customized CRUD and custom operations
        FlowCompiler fc = new FlowCompiler(
                pkg, svc, boundEntity, ro,
                entityMetas, stateMachines, serviceById, opById, serviceClassById,
                injectedRepos, injectedMappers, injectedPeerServices, injectedStateMachines,
                usedStateMachineIds, implImports, flags
        );
        String body = fc.compile();
        return header + body + "    }\n";
    }

    private static String compileUntouchedCrudBody(
            EntityMeta ent,
            String role,
            Map<String, StateMachineMeta> stateMachines,
            Set<String> injectedStateMachines,
            Set<String> usedStateMachineIds,
            Set<String> implImports,
            boolean[] flags
    ) {
        String repo = uncap(ent.name) + "Repository";
        String mapper = uncap(ent.name) + "Mapper";
        return switch (role) {
            case "getAll" -> {
                implImports.add("org.springframework.data.domain.Page");
                implImports.add("org.springframework.data.domain.Pageable");
                yield "        return " + repo + ".findAll(pageable)\n"
                        + "                .map(" + mapper + "::toDto);\n";
            }
            case "getById" -> {
                flags[3] = true;
                yield "        " + ent.name + " entity = " + repo + ".findById(id)\n"
                        + "                .orElseThrow(() -> new ResourceNotFoundException(\"" + ent.name + "\", id));\n"
                        + "        return " + mapper + ".toDto(entity);\n";
            }
            case "create" -> {
                StringBuilder smInit = new StringBuilder();
                for (StateMachineMeta sm : stateMachines.values()) {
                    if (sm.spec.getEntity().equals(ent.name)
                            && sm.spec.getInitialState() != null
                            && sm.validValues.contains(sm.spec.getInitialState())) {
                        injectedStateMachines.add(sm.className);
                        usedStateMachineIds.add(sm.spec.getId());
                        smInit.append("        if (entity.get").append(cap(sm.spec.getField())).append("() == null) {\n")
                                .append("            entity.set").append(cap(sm.spec.getField())).append("(")
                                .append(sm.fieldName).append(".initialState());\n")
                                .append("        }\n");
                    }
                }
                yield "        " + ent.name + " entity = " + mapper + ".toEntity(dto);\n"
                        + "        resolveRelationships(dto, entity);\n"
                        + smInit
                        + "        " + ent.name + " saved = " + repo + ".save(entity);\n"
                        + "        return " + mapper + ".toDto(saved);\n";
            }
            case "update" -> {
                flags[3] = true;
                yield "        " + ent.name + " entity = " + repo + ".findById(id)\n"
                        + "                .orElseThrow(() -> new ResourceNotFoundException(\"" + ent.name + "\", id));\n"
                        + "        " + mapper + ".updateEntityFromDto(dto, entity);\n"
                        + "        resolveRelationships(dto, entity);\n"
                        + "        " + ent.name + " saved = " + repo + ".save(entity);\n"
                        + "        return " + mapper + ".toDto(saved);\n";
            }
            case "delete" -> {
                flags[3] = true;
                yield "        if (!" + repo + ".existsById(id)) {\n"
                        + "            throw new ResourceNotFoundException(\"" + ent.name + "\", id);\n"
                        + "        }\n"
                        + "        " + repo + ".deleteById(id);\n";
            }
            default -> "        // Unsupported CRUD role\n";
        };
    }

    // ───────────────────────── Visual Flow → Typed Java Compiler ─────────────────────────

    private static final class FlowCompiler {
        private final String pkg;
        private final ServiceSpecDto svc;
        private final EntityMeta boundEntity;
        private final ResolvedOp ro;
        private final Map<String, EntityMeta> entityMetas;
        private final Map<String, StateMachineMeta> stateMachines;
        private final Map<String, ServiceSpecDto> serviceById;
        private final Map<String, ServiceOperationSpecDto> opById;
        private final Map<String, String> serviceClassById;
        private final Set<String> injectedRepos;
        private final Set<String> injectedMappers;
        private final Set<String> injectedPeerServices;
        private final Set<String> injectedStateMachines;
        private final Set<String> usedStateMachineIds;
        private final Set<String> implImports;
        private final boolean[] flags;
        private final Map<String, ServiceOperationSpecDto.ServiceNodeDto> nodesById = new LinkedHashMap<>();
        private final List<ServiceOperationSpecDto.ServiceEdgeDto> edges;
        private int tempCounter = 0;

        FlowCompiler(
                String pkg,
                ServiceSpecDto svc,
                EntityMeta boundEntity,
                ResolvedOp ro,
                Map<String, EntityMeta> entityMetas,
                Map<String, StateMachineMeta> stateMachines,
                Map<String, ServiceSpecDto> serviceById,
                Map<String, ServiceOperationSpecDto> opById,
                Map<String, String> serviceClassById,
                Set<String> injectedRepos,
                Set<String> injectedMappers,
                Set<String> injectedPeerServices,
                Set<String> injectedStateMachines,
                Set<String> usedStateMachineIds,
                Set<String> implImports,
                boolean[] flags
        ) {
            this.pkg = pkg;
            this.svc = svc;
            this.boundEntity = boundEntity;
            this.ro = ro;
            this.entityMetas = entityMetas;
            this.stateMachines = stateMachines;
            this.serviceById = serviceById;
            this.opById = opById;
            this.serviceClassById = serviceClassById;
            this.injectedRepos = injectedRepos;
            this.injectedMappers = injectedMappers;
            this.injectedPeerServices = injectedPeerServices;
            this.injectedStateMachines = injectedStateMachines;
            this.usedStateMachineIds = usedStateMachineIds;
            this.implImports = implImports;
            this.flags = flags;
            this.edges = ro.spec.getEdges() != null ? ro.spec.getEdges() : List.of();
            if (ro.spec.getNodes() != null) {
                for (ServiceOperationSpecDto.ServiceNodeDto n : ro.spec.getNodes()) {
                    if (n != null && n.getId() != null) nodesById.put(n.getId(), n);
                }
            }
        }

        String compile() {
            ServiceOperationSpecDto.ServiceNodeDto entry = findEntryNode();
            Map<String, VarType> scope = new LinkedHashMap<>();
            Set<String> declared = new LinkedHashSet<>();

            for (ServiceOperationSpecDto.MethodParamDto p : ro.params) {
                String pName = sanitizeIdentifier(p.getName());
                declared.add(pName);
                scope.put(pName, inferParamVarType(p));
            }
            // Legacy alias `input` pointing to body param if one exists
            if (!scope.containsKey("input")) {
                ro.params.stream()
                        .filter(p -> "body".equalsIgnoreCase(p.getSource()))
                        .findFirst()
                        .ifPresent(p -> scope.put("input", inferParamVarType(p)));
            }

            if (entry == null) {
                return fallbackReturn("        ", scope);
            }

            StringBuilder sb = new StringBuilder();
            boolean terminated = emitFrom(entry, "        ", sb, scope, declared, new HashSet<>());
            if (!terminated && !"void".equals(ro.returnType)) {
                sb.append(fallbackReturn("        ", scope));
            }
            return sb.toString();
        }

        private VarType inferParamVarType(ServiceOperationSpecDto.MethodParamDto p) {
            String t = p.getType() != null ? p.getType().trim() : "Object";
            if (ro.customDtoName != null && ro.customDtoName.equals(t)) {
                return VarType.customDto(t, ro.customDtoFields);
            }
            if (t.endsWith("RequestDto")) {
                String ent = t.substring(0, t.length() - "RequestDto".length());
                if (entityMetas.containsKey(ent)) return VarType.entityDto(t, ent);
            }
            if (t.endsWith("ResponseDto")) {
                String ent = t.substring(0, t.length() - "ResponseDto".length());
                if (entityMetas.containsKey(ent)) return VarType.entityDto(t, ent);
            }
            if (entityMetas.containsKey(t)) {
                return VarType.entity(t);
            }
            return VarType.simple(t);
        }

        private ServiceOperationSpecDto.ServiceNodeDto findEntryNode() {
            for (ServiceOperationSpecDto.ServiceNodeDto n : nodesById.values()) {
                if ("entry.method".equals(n.getKind()) || (n.getKind() != null && n.getKind().startsWith("trigger."))) {
                    return n;
                }
            }
            return nodesById.values().stream().findFirst().orElse(null);
        }

        private ServiceOperationSpecDto.ServiceNodeDto nextNode(String nodeId, String handle) {
            for (ServiceOperationSpecDto.ServiceEdgeDto e : edges) {
                if (nodeId.equals(e.getSource()) && handle.equals(e.getSourceHandle())) {
                    return nodesById.get(e.getTarget());
                }
            }
            return null;
        }

        private boolean emitFrom(
                ServiceOperationSpecDto.ServiceNodeDto node,
                String indent,
                StringBuilder out,
                Map<String, VarType> scope,
                Set<String> declared,
                Set<String> visiting
        ) {
            if (node == null || !visiting.add(node.getId())) return false;
            try {
                String kind = node.getKind() != null ? node.getKind() : "";
                Map<String, Object> c = node.getConfig() != null ? node.getConfig() : Map.of();

                return switch (kind) {
                    case "entry.method", "trigger.manual", "trigger.webhook", "trigger.schedule", "trigger.entity" ->
                            emitNext(node, "next", indent, out, scope, declared, visiting);
                    case "data.find" -> emitDataFind(node, c, indent, out, scope, declared, visiting);
                    case "data.create" -> emitDataCreate(node, c, indent, out, scope, declared, visiting);
                    case "data.update" -> emitDataUpdate(node, c, indent, out, scope, declared, visiting);
                    case "data.save" -> emitDataSave(node, c, indent, out, scope, declared, visiting);
                    case "data.delete" -> emitDataDelete(node, c, indent, out, scope, declared, visiting);
                    case "map.toEntity" -> emitMapToEntity(node, c, indent, out, scope, declared, visiting);
                    case "map.updateFromDto" -> emitMapUpdateFromDto(node, c, indent, out, scope, declared, visiting);
                    case "map.toDto" -> emitMapToDto(node, c, indent, out, scope, declared, visiting);
                    case "service.call" -> emitServiceCall(node, c, indent, out, scope, declared, visiting);
                    case "state.transition" -> emitStateTransition(node, c, indent, out, scope, declared, visiting);
                    case "logic.if" -> emitLogicIf(node, c, indent, out, scope, declared, visiting);
                    case "logic.set" -> emitLogicSet(node, c, indent, out, scope, declared, visiting);
                    case "logic.math" -> emitLogicMath(node, c, indent, out, scope, declared, visiting);
                    case "logic.aggregate" -> emitLogicAggregate(node, c, indent, out, scope, declared, visiting);
                    case "control.forEach" -> emitForEach(node, c, indent, out, scope, declared, visiting);
                    case "control.throw" -> emitControlThrow(c, indent, out, scope);
                    case "control.return" -> emitControlReturn(c, indent, out, scope);
                    case "control.stop" -> emitControlStop(c, indent, out, scope);
                    case "http.request" -> emitHttpRequest(node, c, indent, out, scope, declared, visiting);
                    case "notify.email" -> emitNotifyEmail(node, c, indent, out, scope, declared, visiting);
                    default -> emitNext(node, "next", indent, out, scope, declared, visiting);
                };
            } finally {
                visiting.remove(node.getId());
            }
        }

        private boolean emitNext(
                ServiceOperationSpecDto.ServiceNodeDto node,
                String handle,
                String indent,
                StringBuilder out,
                Map<String, VarType> scope,
                Set<String> declared,
                Set<String> visiting
        ) {
            ServiceOperationSpecDto.ServiceNodeDto nxt = nextNode(node.getId(), handle);
            return nxt != null && emitFrom(nxt, indent, out, scope, declared, visiting);
        }

        private String declareVar(String desired, VarType type, String expr, String indent, StringBuilder out, Map<String, VarType> scope, Set<String> declared) {
            String base = sanitizeIdentifier(desired);
            if (declared.contains(base)) {
                VarType existing = scope.get(base);
                if (existing != null && existing.javaType.equals(type.javaType)) {
                    out.append(indent).append(base).append(" = ").append(expr).append(";\n");
                    scope.put(base, type);
                    return base;
                }
                int n = 2;
                while (declared.contains(base + n)) n++;
                base = base + n;
            }
            declared.add(base);
            scope.put(base, type);
            out.append(indent).append(type.javaType).append(" ").append(base).append(" = ").append(expr).append(";\n");
            return base;
        }

        private boolean emitDataFind(
                ServiceOperationSpecDto.ServiceNodeDto node, Map<String, Object> c, String indent,
                StringBuilder out, Map<String, VarType> scope, Set<String> declared, Set<String> visiting
        ) {
            String entName = str(c.get("entity"));
            EntityMeta ent = entityMetas.get(entName);
            if (ent == null) {
                out.append(indent).append("// Select an entity to query\n");
                return emitNext(node, "next", indent, out, scope, declared, visiting);
            }
            injectedRepos.add(ent.name);
            String repo = uncap(ent.name) + "Repository";
            String mode = str(c.get("mode"));
            String outVar = str(c.get("output")).isEmpty() ? uncap(ent.name) : str(c.get("output"));

            if ("page".equals(mode)) {
                implImports.add("org.springframework.data.domain.Page");
                implImports.add("org.springframework.data.domain.Pageable");
                String pageableVar = scope.containsKey("pageable") ? "pageable" : "Pageable.unpaged()";
                declareVar(outVar, VarType.pageOf(ent.name, ent.name), repo + ".findAll(" + pageableVar + ")", indent, out, scope, declared);
            } else if ("byId".equals(mode)) {
                TypedExpr idExpr = coerceExpr(resolveExpr(str(c.get("id")), scope), ent.pkType);
                boolean throw404 = boolVal(c.get("orThrowNotFound"), false);
                String call;
                if (throw404) {
                    flags[3] = true;
                    call = repo + ".findById(" + idExpr.code + ")\n"
                            + indent + "        .orElseThrow(() -> new ResourceNotFoundException(\"" + ent.name + "\", " + idExpr.code + "))";
                } else {
                    call = repo + ".findById(" + idExpr.code + ").orElse(null)";
                }
                declareVar(outVar, VarType.entity(ent.name), call, indent, out, scope, declared);
            } else {
                @SuppressWarnings("unchecked")
                List<Map<String, Object>> filters = c.get("filters") instanceof List<?> l
                        ? (List<Map<String, Object>>) l : List.of();
                String sortField = str(c.get("sortField"));
                String sortDir = str(c.get("sortDir"));
                int limit = intVal(c.get("limit"), 0);
                boolean isFirst = "first".equals(mode);

                if (filters.isEmpty() && sortField.isEmpty()) {
                    if (isFirst) {
                        declareVar(outVar, VarType.entity(ent.name), repo + ".findAll().stream().findFirst().orElse(null)", indent, out, scope, declared);
                    } else if (limit > 0) {
                        implImports.add("org.springframework.data.domain.PageRequest");
                        implImports.add("java.util.List");
                        declareVar(outVar, VarType.listOf(ent.name, ent.name), repo + ".findAll(PageRequest.of(0, " + limit + ")).getContent()", indent, out, scope, declared);
                    } else {
                        implImports.add("java.util.List");
                        declareVar(outVar, VarType.listOf(ent.name, ent.name), repo + ".findAll()", indent, out, scope, declared);
                    }
                } else {
                    implImports.add("org.springframework.data.jpa.domain.Specification");
                    implImports.add("jakarta.persistence.criteria.Predicate");
                    implImports.add("java.util.ArrayList");
                    implImports.add("java.util.List");
                    String specVar = "spec" + (++tempCounter);
                    out.append(indent).append("Specification<").append(ent.name).append("> ").append(specVar).append(" = (root, query, cb) -> {\n");
                    out.append(indent).append("    List<Predicate> predicates = new ArrayList<>();\n");
                    for (Map<String, Object> f : filters) {
                        String field = str(f.get("field"));
                        String op = str(f.get("op"));
                        String val = str(f.get("value"));
                        if (field.isEmpty()) continue;
                        emitSpecPredicate(ent, field, op, val, indent + "    ", out, scope);
                    }
                    out.append(indent).append("    return cb.and(predicates.toArray(new Predicate[0]));\n");
                    out.append(indent).append("};\n");

                    String sortExpr = null;
                    if (!sortField.isEmpty()) {
                        implImports.add("org.springframework.data.domain.Sort");
                        String dir = "desc".equalsIgnoreCase(sortDir) ? "Sort.Direction.DESC" : "Sort.Direction.ASC";
                        sortExpr = "Sort.by(" + dir + ", " + jstr(sortField) + ")";
                    }

                    if (isFirst) {
                        implImports.add("org.springframework.data.domain.PageRequest");
                        String pr = sortExpr != null ? "PageRequest.of(0, 1, " + sortExpr + ")" : "PageRequest.of(0, 1)";
                        declareVar(outVar, VarType.entity(ent.name), repo + ".findAll(" + specVar + ", " + pr + ").stream().findFirst().orElse(null)", indent, out, scope, declared);
                    } else if (limit > 0) {
                        implImports.add("org.springframework.data.domain.PageRequest");
                        String pr = sortExpr != null ? "PageRequest.of(0, " + limit + ", " + sortExpr + ")" : "PageRequest.of(0, " + limit + ")";
                        declareVar(outVar, VarType.listOf(ent.name, ent.name), repo + ".findAll(" + specVar + ", " + pr + ").getContent()", indent, out, scope, declared);
                    } else if (sortExpr != null) {
                        declareVar(outVar, VarType.listOf(ent.name, ent.name), repo + ".findAll(" + specVar + ", " + sortExpr + ")", indent, out, scope, declared);
                    } else {
                        declareVar(outVar, VarType.listOf(ent.name, ent.name), repo + ".findAll(" + specVar + ")", indent, out, scope, declared);
                    }
                }
            }
            return emitNext(node, "next", indent, out, scope, declared, visiting);
        }

        private void emitSpecPredicate(EntityMeta ent, String field, String op, String rawVal, String indent, StringBuilder out, Map<String, VarType> scope) {
            String attrType = ent.attrJavaTypes.getOrDefault(field, "String");
            String pathExpr = "root.get(" + jstr(field) + ")";
            switch (op) {
                case "isNull" -> out.append(indent).append("predicates.add(cb.isNull(").append(pathExpr).append("));\n");
                case "notNull" -> out.append(indent).append("predicates.add(cb.isNotNull(").append(pathExpr).append("));\n");
                case "eq" -> {
                    TypedExpr rhs = coerceExpr(resolveExpr(rawVal, scope), attrType);
                    out.append(indent).append("predicates.add(cb.equal(").append(pathExpr).append(", ").append(rhs.code).append("));\n");
                }
                case "neq" -> {
                    TypedExpr rhs = coerceExpr(resolveExpr(rawVal, scope), attrType);
                    out.append(indent).append("predicates.add(cb.notEqual(").append(pathExpr).append(", ").append(rhs.code).append("));\n");
                }
                case "gt", "gte", "lt", "lte" -> {
                    TypedExpr rhs = coerceExpr(resolveExpr(rawVal, scope), attrType);
                    String fn = switch (op) {
                        case "gt" -> "greaterThan";
                        case "gte" -> "greaterThanOrEqualTo";
                        case "lt" -> "lessThan";
                        default -> "lessThanOrEqualTo";
                    };
                    out.append(indent).append("predicates.add(cb.").append(fn).append("(root.<").append(attrType)
                            .append(">get(").append(jstr(field)).append("), ").append(rhs.code).append("));\n");
                }
                case "contains" -> {
                    TypedExpr rhs = coerceExpr(resolveExpr(rawVal, scope), "String");
                    out.append(indent).append("predicates.add(cb.like(cb.lower(root.get(").append(jstr(field))
                            .append(")), \"%\" + String.valueOf(").append(rhs.code).append(").toLowerCase() + \"%\"));\n");
                }
                case "startsWith" -> {
                    TypedExpr rhs = coerceExpr(resolveExpr(rawVal, scope), "String");
                    out.append(indent).append("predicates.add(cb.like(cb.lower(root.get(").append(jstr(field))
                            .append(")), String.valueOf(").append(rhs.code).append(").toLowerCase() + \"%\"));\n");
                }
                case "endsWith" -> {
                    TypedExpr rhs = coerceExpr(resolveExpr(rawVal, scope), "String");
                    out.append(indent).append("predicates.add(cb.like(cb.lower(root.get(").append(jstr(field))
                            .append(")), \"%\" + String.valueOf(").append(rhs.code).append(").toLowerCase()));\n");
                }
                default -> {
                    TypedExpr rhs = coerceExpr(resolveExpr(rawVal, scope), attrType);
                    out.append(indent).append("predicates.add(cb.equal(").append(pathExpr).append(", ").append(rhs.code).append("));\n");
                }
            }
        }

        private boolean emitDataCreate(
                ServiceOperationSpecDto.ServiceNodeDto node, Map<String, Object> c, String indent,
                StringBuilder out, Map<String, VarType> scope, Set<String> declared, Set<String> visiting
        ) {
            String entName = str(c.get("entity"));
            EntityMeta ent = entityMetas.get(entName);
            if (ent == null) return emitNext(node, "next", indent, out, scope, declared, visiting);

            injectedRepos.add(ent.name);
            String draftVar = "new" + ent.name + (++tempCounter);
            out.append(indent).append(ent.name).append(" ").append(draftVar).append(" = new ").append(ent.name).append("();\n");

            @SuppressWarnings("unchecked")
            List<Map<String, Object>> fields = c.get("fields") instanceof List<?> l ? (List<Map<String, Object>>) l : List.of();
            Set<String> explicitFields = new HashSet<>();
            for (Map<String, Object> f : fields) {
                String fn = str(f.get("name"));
                if (!fn.isEmpty()) explicitFields.add(fn);
            }

            // Apply initial state from state machine beans when not explicitly overridden
            for (StateMachineMeta sm : stateMachines.values()) {
                if (sm.spec.getEntity().equals(ent.name)
                        && sm.spec.getInitialState() != null
                        && sm.validValues.contains(sm.spec.getInitialState())
                        && !explicitFields.contains(sm.spec.getField())) {
                    injectedStateMachines.add(sm.className);
                    usedStateMachineIds.add(sm.spec.getId());
                    out.append(indent).append(draftVar).append(".set").append(cap(sm.spec.getField()))
                            .append("(").append(sm.fieldName).append(".initialState());\n");
                }
            }

            emitEntitySetters(ent, draftVar, fields, true, indent, out, scope);

            String outVar = str(c.get("output")).isEmpty() ? "created" : str(c.get("output"));
            declareVar(outVar, VarType.entity(ent.name), uncap(ent.name) + "Repository.save(" + draftVar + ")", indent, out, scope, declared);
            return emitNext(node, "next", indent, out, scope, declared, visiting);
        }

        private boolean emitDataUpdate(
                ServiceOperationSpecDto.ServiceNodeDto node, Map<String, Object> c, String indent,
                StringBuilder out, Map<String, VarType> scope, Set<String> declared, Set<String> visiting
        ) {
            String entName = str(c.get("entity"));
            EntityMeta ent = entityMetas.get(entName);
            if (ent == null) return emitNext(node, "next", indent, out, scope, declared, visiting);

            injectedRepos.add(ent.name);
            TypedExpr target = resolveExpr(str(c.get("target")), scope);
            @SuppressWarnings("unchecked")
            List<Map<String, Object>> fields = c.get("fields") instanceof List<?> l ? (List<Map<String, Object>>) l : List.of();
            emitEntitySetters(ent, target.code, fields, false, indent, out, scope);
            out.append(indent).append(uncap(ent.name)).append("Repository.save(").append(target.code).append(");\n");
            return emitNext(node, "next", indent, out, scope, declared, visiting);
        }

        private void emitEntitySetters(
                EntityMeta ent, String targetVar, List<Map<String, Object>> fields, boolean skipAutoPk,
                String indent, StringBuilder out, Map<String, VarType> scope
        ) {
            for (Map<String, Object> f : fields) {
                String fname = str(f.get("name"));
                String rawVal = str(f.get("value"));
                if (fname.isEmpty()) continue;
                AttributeDto attr = ent.attrsByName.get(fname);
                if (attr != null) {
                    if (skipAutoPk && attr.isPrimaryKey() && !"String".equals(attr.getType())) continue;
                    String expectedType = ent.attrJavaTypes.get(fname);
                    if ("Enum".equalsIgnoreCase(attr.getType())) {
                        implImports.add(pkg + ".entity." + expectedType);
                    }
                    TypedExpr rhs = coerceExpr(resolveExpr(rawVal, scope), expectedType);
                    out.append(indent).append(targetVar).append(".set").append(cap(fname)).append("(").append(rhs.code).append(");\n");
                    continue;
                }
                RelationMeta rel = ent.relationsByField.get(fname);
                if (rel != null && !rel.isCollection) {
                    TypedExpr rhs = resolveExpr(rawVal, scope);
                    if (rel.targetType.equals(rhs.type.javaType)) {
                        out.append(indent).append(targetVar).append(".set").append(cap(fname)).append("(").append(rhs.code).append(");\n");
                    } else {
                        injectedRepos.add(rel.targetType);
                        flags[3] = true;
                        TypedExpr idExpr = coerceExpr(rhs, rel.targetIdType);
                        out.append(indent).append("if (").append(idExpr.code).append(" != null) {\n")
                                .append(indent).append("    ").append(targetVar).append(".set").append(cap(fname)).append("(")
                                .append(uncap(rel.targetType)).append("Repository.findById(").append(idExpr.code).append(")\n")
                                .append(indent).append("            .orElseThrow(() -> new ResourceNotFoundException(\"")
                                .append(rel.targetType).append("\", ").append(idExpr.code).append(")));\n")
                                .append(indent).append("}\n");
                    }
                }
            }
        }

        private boolean emitDataSave(
                ServiceOperationSpecDto.ServiceNodeDto node, Map<String, Object> c, String indent,
                StringBuilder out, Map<String, VarType> scope, Set<String> declared, Set<String> visiting
        ) {
            String entName = str(c.get("entity"));
            EntityMeta ent = entityMetas.get(entName);
            if (ent == null) return emitNext(node, "next", indent, out, scope, declared, visiting);
            injectedRepos.add(ent.name);
            TypedExpr target = resolveExpr(str(c.get("target")), scope);
            String outVar = str(c.get("output")).isEmpty() ? "saved" : str(c.get("output"));
            declareVar(outVar, VarType.entity(ent.name), uncap(ent.name) + "Repository.save(" + target.code + ")", indent, out, scope, declared);
            return emitNext(node, "next", indent, out, scope, declared, visiting);
        }

        private boolean emitDataDelete(
                ServiceOperationSpecDto.ServiceNodeDto node, Map<String, Object> c, String indent,
                StringBuilder out, Map<String, VarType> scope, Set<String> declared, Set<String> visiting
        ) {
            String entName = str(c.get("entity"));
            EntityMeta ent = entityMetas.get(entName);
            if (ent == null) return emitNext(node, "next", indent, out, scope, declared, visiting);
            injectedRepos.add(ent.name);
            String repo = uncap(ent.name) + "Repository";

            if (boolVal(c.get("deleteById"), false)) {
                TypedExpr idExpr = coerceExpr(resolveExpr(str(c.get("id")), scope), ent.pkType);
                if (boolVal(c.get("orThrowNotFound"), true)) {
                    flags[3] = true;
                    out.append(indent).append("if (!").append(repo).append(".existsById(").append(idExpr.code).append(")) {\n")
                            .append(indent).append("    throw new ResourceNotFoundException(\"").append(ent.name).append("\", ").append(idExpr.code).append(");\n")
                            .append(indent).append("}\n");
                }
                out.append(indent).append(repo).append(".deleteById(").append(idExpr.code).append(");\n");
            } else {
                TypedExpr target = resolveExpr(str(c.get("target")), scope);
                out.append(indent).append(repo).append(".delete(").append(target.code).append(");\n");
            }
            return emitNext(node, "next", indent, out, scope, declared, visiting);
        }

        private boolean emitMapToEntity(
                ServiceOperationSpecDto.ServiceNodeDto node, Map<String, Object> c, String indent,
                StringBuilder out, Map<String, VarType> scope, Set<String> declared, Set<String> visiting
        ) {
            String entName = str(c.get("entity"));
            EntityMeta ent = entityMetas.get(entName);
            if (ent == null) return emitNext(node, "next", indent, out, scope, declared, visiting);
            injectedMappers.add(ent.name);
            TypedExpr dtoExpr = resolveExpr(str(c.get("dtoVar")).isEmpty() ? "{{dto}}" : str(c.get("dtoVar")), scope);
            String outVar = str(c.get("output")).isEmpty() ? uncap(ent.name) : str(c.get("output"));
            String actualVar = declareVar(outVar, VarType.entity(ent.name), uncap(ent.name) + "Mapper.toEntity(" + dtoExpr.code + ")", indent, out, scope, declared);
            if (boolVal(c.get("resolveRelations"), true) && boundEntity != null && boundEntity.name.equals(ent.name)) {
                flags[0] = true;
                out.append(indent).append("resolveRelationships(").append(dtoExpr.code).append(", ").append(actualVar).append(");\n");
            }
            // Enforce initial state for any state machine on this entity when unset
            for (StateMachineMeta sm : stateMachines.values()) {
                if (sm.spec.getEntity().equals(ent.name)
                        && sm.spec.getInitialState() != null
                        && sm.validValues.contains(sm.spec.getInitialState())) {
                    injectedStateMachines.add(sm.className);
                    usedStateMachineIds.add(sm.spec.getId());
                    out.append(indent).append("if (").append(actualVar).append(".get").append(cap(sm.spec.getField())).append("() == null) {\n")
                            .append(indent).append("    ").append(actualVar).append(".set").append(cap(sm.spec.getField()))
                            .append("(").append(sm.fieldName).append(".initialState());\n")
                            .append(indent).append("}\n");
                }
            }
            return emitNext(node, "next", indent, out, scope, declared, visiting);
        }

        private boolean emitMapUpdateFromDto(
                ServiceOperationSpecDto.ServiceNodeDto node, Map<String, Object> c, String indent,
                StringBuilder out, Map<String, VarType> scope, Set<String> declared, Set<String> visiting
        ) {
            String entName = str(c.get("entity"));
            EntityMeta ent = entityMetas.get(entName);
            if (ent == null) return emitNext(node, "next", indent, out, scope, declared, visiting);
            injectedMappers.add(ent.name);
            TypedExpr target = resolveExpr(str(c.get("target")), scope);
            TypedExpr dtoExpr = resolveExpr(str(c.get("dtoVar")).isEmpty() ? "{{dto}}" : str(c.get("dtoVar")), scope);
            out.append(indent).append(uncap(ent.name)).append("Mapper.updateEntityFromDto(").append(dtoExpr.code).append(", ").append(target.code).append(");\n");
            if (boolVal(c.get("resolveRelations"), true) && boundEntity != null && boundEntity.name.equals(ent.name)) {
                flags[0] = true;
                out.append(indent).append("resolveRelationships(").append(dtoExpr.code).append(", ").append(target.code).append(");\n");
            }
            return emitNext(node, "next", indent, out, scope, declared, visiting);
        }

        private boolean emitMapToDto(
                ServiceOperationSpecDto.ServiceNodeDto node, Map<String, Object> c, String indent,
                StringBuilder out, Map<String, VarType> scope, Set<String> declared, Set<String> visiting
        ) {
            String entName = str(c.get("entity"));
            EntityMeta ent = entityMetas.get(entName);
            if (ent == null) return emitNext(node, "next", indent, out, scope, declared, visiting);
            injectedMappers.add(ent.name);
            TypedExpr target = resolveExpr(str(c.get("target")), scope);
            String outVar = str(c.get("output")).isEmpty() ? "responseDto" : str(c.get("output"));
            String mapper = uncap(ent.name) + "Mapper";
            if (target.type.isPage) {
                implImports.add("org.springframework.data.domain.Page");
                declareVar(outVar, VarType.pageOf(ent.name + "ResponseDto", ent.name), target.code + ".map(" + mapper + "::toDto)", indent, out, scope, declared);
            } else if (target.type.isList) {
                implImports.add("java.util.List");
                declareVar(outVar, VarType.listOf(ent.name + "ResponseDto", ent.name), mapper + ".toDtoList(" + target.code + ")", indent, out, scope, declared);
            } else {
                declareVar(outVar, VarType.entityDto(ent.name + "ResponseDto", ent.name), mapper + ".toDto(" + target.code + ")", indent, out, scope, declared);
            }
            return emitNext(node, "next", indent, out, scope, declared, visiting);
        }

        private boolean emitServiceCall(
                ServiceOperationSpecDto.ServiceNodeDto node, Map<String, Object> c, String indent,
                StringBuilder out, Map<String, VarType> scope, Set<String> declared, Set<String> visiting
        ) {
            String targetSvcId = str(c.get("targetServiceId"));
            String targetOpId = str(c.get("targetOperationId"));
            ServiceSpecDto targetSvc = serviceById.get(targetSvcId);
            ServiceOperationSpecDto targetOp = opById.get(targetOpId);
            if (targetSvc == null || targetOp == null) {
                out.append(indent).append("// Configure target service operation to call\n");
                return emitNext(node, "next", indent, out, scope, declared, visiting);
            }

            String targetSvcClass = serviceClassById.get(targetSvcId);
            boolean isSelf = targetSvcId.equals(svc.getId());
            if (!isSelf) {
                injectedPeerServices.add(targetSvcClass);
            }
            String receiver = isSelf ? "this" : uncap(targetSvcClass);
            String targetMethod = sanitizeMethodName(targetOp.getMethodName(), targetOp.getName());
            EntityMeta targetBound = "entity".equalsIgnoreCase(targetSvc.getKind()) ? entityMetas.get(targetSvc.getEntityName()) : null;
            List<ServiceOperationSpecDto.MethodParamDto> targetParams = resolveParams(targetOp, targetBound);
            String targetRet = resolveReturnType(targetOp, targetBound);

            @SuppressWarnings("unchecked")
            List<Map<String, Object>> callArgs = c.get("callArgs") instanceof List<?> l ? (List<Map<String, Object>>) l : List.of();
            Map<String, String> argByName = new LinkedHashMap<>();
            for (Map<String, Object> a : callArgs) {
                String an = str(a.get("name"));
                if (!an.isEmpty()) argByName.put(an, str(a.get("value")));
            }

            List<String> renderedArgs = new ArrayList<>();
            for (int i = 0; i < targetParams.size(); i++) {
                ServiceOperationSpecDto.MethodParamDto tp = targetParams.get(i);
                String rawVal = argByName.containsKey(tp.getName())
                        ? argByName.get(tp.getName())
                        : (i < callArgs.size() ? str(callArgs.get(i).get("value")) : "");
                TypedExpr te = rawVal.isEmpty()
                        ? new TypedExpr("null", VarType.simple(tp.getType()), true, "")
                        : coerceExpr(resolveExpr(rawVal, scope), tp.getType());
                renderedArgs.add(te.code);
            }

            String callExpr = receiver + "." + targetMethod + "(" + String.join(", ", renderedArgs) + ")";
            String outVar = str(c.get("output"));
            if (!"void".equals(targetRet) && !outVar.isEmpty()) {
                addTypeImports(implImports, pkg, targetRet, entityMetas, Set.of());
                declareVar(outVar, inferTypeFromString(targetRet), callExpr, indent, out, scope, declared);
            } else {
                out.append(indent).append(callExpr).append(";\n");
            }
            return emitNext(node, "next", indent, out, scope, declared, visiting);
        }

        private boolean emitStateTransition(
                ServiceOperationSpecDto.ServiceNodeDto node, Map<String, Object> c, String indent,
                StringBuilder out, Map<String, VarType> scope, Set<String> declared, Set<String> visiting
        ) {
            String smId = str(c.get("stateMachineId"));
            StateMachineMeta sm = stateMachines.get(smId);
            if (sm == null) {
                implImports.add(pkg + ".exception.BusinessException");
                implImports.add("org.springframework.http.HttpStatus");
                out.append(indent).append("throw new BusinessException(HttpStatus.BAD_REQUEST, \"State machine not configured\");\n");
                return true;
            }
            injectedStateMachines.add(sm.className);
            usedStateMachineIds.add(sm.spec.getId());
            injectedRepos.add(sm.spec.getEntity());
            implImports.add(pkg + ".entity." + sm.enumType);

            TypedExpr target = resolveExpr(str(c.get("target")), scope);
            TypedExpr toState = coerceExpr(resolveExpr(str(c.get("toState")), scope), sm.enumType);
            String currentExpr = target.code + ".get" + cap(sm.spec.getField()) + "()";

            ServiceOperationSpecDto.ServiceNodeDto okNode = nextNode(node.getId(), "ok");
            ServiceOperationSpecDto.ServiceNodeDto failNode = nextNode(node.getId(), "failed");

            // Guard-clause style when failure branch throws (default or explicit)
            StringBuilder failSb = new StringBuilder();
            boolean failTerminated;
            if (failNode != null) {
                failTerminated = emitFrom(failNode, indent + "    ", failSb, new LinkedHashMap<>(scope), new LinkedHashSet<>(declared), new HashSet<>(visiting));
            } else {
                implImports.add(pkg + ".exception.BusinessException");
                implImports.add("org.springframework.http.HttpStatus");
                failSb.append(indent).append("    throw new BusinessException(HttpStatus.CONFLICT, \"Cannot transition ")
                        .append(sm.spec.getEntity()).append(".").append(sm.spec.getField())
                        .append(" from \" + ").append(currentExpr).append(" + \" to \" + ").append(toState.code).append(");\n");
                failTerminated = true;
            }

            if (failTerminated) {
                out.append(indent).append("if (!").append(sm.fieldName).append(".canTransition(")
                        .append(currentExpr).append(", ").append(toState.code).append(")) {\n")
                        .append(failSb)
                        .append(indent).append("}\n")
                        .append(indent).append(target.code).append(".set").append(cap(sm.spec.getField())).append("(").append(toState.code).append(");\n")
                        .append(indent).append(uncap(sm.spec.getEntity())).append("Repository.save(").append(target.code).append(");\n");
                return okNode != null && emitFrom(okNode, indent, out, scope, declared, visiting);
            }

            out.append(indent).append("if (").append(sm.fieldName).append(".canTransition(")
                    .append(currentExpr).append(", ").append(toState.code).append(")) {\n")
                    .append(indent).append("    ").append(target.code).append(".set").append(cap(sm.spec.getField())).append("(").append(toState.code).append(");\n")
                    .append(indent).append("    ").append(uncap(sm.spec.getEntity())).append("Repository.save(").append(target.code).append(");\n");
            boolean okTerm = okNode != null && emitFrom(okNode, indent + "    ", out, new LinkedHashMap<>(scope), new LinkedHashSet<>(declared), new HashSet<>(visiting));
            out.append(indent).append("} else {\n").append(failSb).append(indent).append("}\n");
            return okTerm && failTerminated;
        }

        private boolean emitLogicIf(
                ServiceOperationSpecDto.ServiceNodeDto node, Map<String, Object> c, String indent,
                StringBuilder out, Map<String, VarType> scope, Set<String> declared, Set<String> visiting
        ) {
            @SuppressWarnings("unchecked")
            List<Map<String, Object>> conds = c.get("conditions") instanceof List<?> l ? (List<Map<String, Object>>) l : List.of();
            String match = str(c.get("match"));
            String joiner = "any".equalsIgnoreCase(match) ? " || " : " && ";
            List<String> parts = new ArrayList<>();
            for (Map<String, Object> cond : conds) {
                parts.add(compileCondition(str(cond.get("left")), str(cond.get("op")), str(cond.get("right")), scope));
            }
            String condExpr = parts.isEmpty() ? "false" : String.join(joiner, parts);

            ServiceOperationSpecDto.ServiceNodeDto trueNode = nextNode(node.getId(), "true");
            ServiceOperationSpecDto.ServiceNodeDto falseNode = nextNode(node.getId(), "false");

            StringBuilder trueSb = new StringBuilder();
            boolean trueTerm = trueNode != null && emitFrom(trueNode, indent + "    ", trueSb, new LinkedHashMap<>(scope), new LinkedHashSet<>(declared), new HashSet<>(visiting));

            StringBuilder falseSb = new StringBuilder();
            boolean falseTerm = falseNode != null && emitFrom(falseNode, indent + "    ", falseSb, new LinkedHashMap<>(scope), new LinkedHashSet<>(declared), new HashSet<>(visiting));

            // Clean guard clause when true branch terminates and false continues
            if (trueTerm && falseNode != null && !falseTerm) {
                out.append(indent).append("if (").append(condExpr).append(") {\n")
                        .append(trueSb)
                        .append(indent).append("}\n");
                return emitFrom(falseNode, indent, out, scope, declared, visiting);
            }
            // Clean guard clause when false branch terminates and true continues
            if (falseTerm && trueNode != null && !trueTerm) {
                out.append(indent).append("if (!(").append(condExpr).append(")) {\n")
                        .append(falseSb)
                        .append(indent).append("}\n");
                return emitFrom(trueNode, indent, out, scope, declared, visiting);
            }

            out.append(indent).append("if (").append(condExpr).append(") {\n");
            if (trueSb.isEmpty()) out.append(indent).append("    // Yes branch\n");
            else out.append(trueSb);
            if (falseNode != null) {
                out.append(indent).append("} else {\n").append(falseSb);
            }
            out.append(indent).append("}\n");
            return trueTerm && falseTerm;
        }

        private String compileCondition(String leftRaw, String op, String rightRaw, Map<String, VarType> scope) {
            TypedExpr lhs = resolveExpr(leftRaw, scope);
            return switch (op) {
                case "isNull" -> "(" + lhs.code + " == null)";
                case "notNull" -> "(" + lhs.code + " != null)";
                case "eq", "neq" -> {
                    TypedExpr rhs = coerceExpr(resolveExpr(rightRaw, scope), lhs.type.javaType);
                    boolean neg = "neq".equals(op);
                    if ("BigDecimal".equals(lhs.type.javaType) || "BigDecimal".equals(rhs.type.javaType)) {
                        String l = asBigDecimal(lhs);
                        String r = asBigDecimal(rhs);
                        yield "(" + l + " != null && " + r + " != null && " + l + ".compareTo(" + r + ") " + (neg ? "!= 0" : "== 0") + ")";
                    }
                    implImports.add("java.util.Objects");
                    yield (neg ? "!" : "") + "Objects.equals(" + lhs.code + ", " + rhs.code + ")";
                }
                case "lt", "lte", "gt", "gte" -> {
                    TypedExpr rhs = coerceExpr(resolveExpr(rightRaw, scope), lhs.type.javaType);
                    String cmpOp = switch (op) {
                        case "lt" -> "< 0";
                        case "lte" -> "<= 0";
                        case "gt" -> "> 0";
                        default -> ">= 0";
                    };
                    if ("BigDecimal".equals(lhs.type.javaType) || "BigDecimal".equals(rhs.type.javaType)) {
                        String l = asBigDecimal(lhs);
                        String r = asBigDecimal(rhs);
                        yield "(" + l + " != null && " + r + " != null && " + l + ".compareTo(" + r + ") " + cmpOp + ")";
                    }
                    if ("LocalDate".equals(lhs.type.javaType) || "LocalDateTime".equals(lhs.type.javaType)) {
                        yield "(" + lhs.code + " != null && " + rhs.code + " != null && " + lhs.code + ".compareTo(" + rhs.code + ") " + cmpOp + ")";
                    }
                    String rawOp = switch (op) {
                        case "lt" -> "<";
                        case "lte" -> "<=";
                        case "gt" -> ">";
                        default -> ">=";
                    };
                    yield "(" + lhs.code + " != null && " + rhs.code + " != null && " + lhs.code + " " + rawOp + " " + rhs.code + ")";
                }
                case "contains", "startsWith", "endsWith" -> {
                    TypedExpr rhs = coerceExpr(resolveExpr(rightRaw, scope), "String");
                    yield "(" + lhs.code + " != null && String.valueOf(" + lhs.code + ")." + op + "(String.valueOf(" + rhs.code + ")))";
                }
                case "in" -> {
                    implImports.add("java.util.List");
                    List<String> items = Arrays.stream(rightRaw.split(","))
                            .map(String::trim).filter(s -> !s.isEmpty()).map(SpringServiceCodegen::jstr).toList();
                    yield "List.of(" + String.join(", ", items) + ").contains(String.valueOf(" + lhs.code + "))";
                }
                default -> {
                    implImports.add("java.util.Objects");
                    TypedExpr rhs = coerceExpr(resolveExpr(rightRaw, scope), lhs.type.javaType);
                    yield "Objects.equals(" + lhs.code + ", " + rhs.code + ")";
                }
            };
        }

        private boolean emitLogicSet(
                ServiceOperationSpecDto.ServiceNodeDto node, Map<String, Object> c, String indent,
                StringBuilder out, Map<String, VarType> scope, Set<String> declared, Set<String> visiting
        ) {
            @SuppressWarnings("unchecked")
            List<Map<String, Object>> assigns = c.get("assignments") instanceof List<?> l ? (List<Map<String, Object>>) l : List.of();
            for (Map<String, Object> a : assigns) {
                String name = str(a.get("name"));
                if (name.isEmpty()) continue;
                TypedExpr val = resolveExpr(str(a.get("value")), scope);
                declareVar(name, val.type, val.code, indent, out, scope, declared);
            }
            return emitNext(node, "next", indent, out, scope, declared, visiting);
        }

        private boolean emitLogicMath(
                ServiceOperationSpecDto.ServiceNodeDto node, Map<String, Object> c, String indent,
                StringBuilder out, Map<String, VarType> scope, Set<String> declared, Set<String> visiting
        ) {
            TypedExpr l = resolveExpr(str(c.get("left")), scope);
            TypedExpr r = resolveExpr(str(c.get("right")), scope);
            String op = str(c.get("op")).isEmpty() ? "*" : str(c.get("op"));
            String outVar = str(c.get("output")).isEmpty() ? "result" : str(c.get("output"));

            boolean useBigDec = "BigDecimal".equals(l.type.javaType) || "BigDecimal".equals(r.type.javaType) || "/".equals(op);
            if (useBigDec) {
                implImports.add("java.math.BigDecimal");
                String lb = asBigDecimal(l);
                String rb = asBigDecimal(r);
                String expr = switch (op) {
                    case "+" -> lb + ".add(" + rb + ")";
                    case "-" -> lb + ".subtract(" + rb + ")";
                    case "/" -> {
                        implImports.add("java.math.RoundingMode");
                        yield lb + ".divide(" + rb + ", 2, RoundingMode.HALF_UP)";
                    }
                    default -> lb + ".multiply(" + rb + ")";
                };
                declareVar(outVar, VarType.simple("BigDecimal"), expr, indent, out, scope, declared);
            } else if ("Double".equals(l.type.javaType) || "Double".equals(r.type.javaType)) {
                String expr = "(" + asNumericPrimitive(l, "double") + " " + op + " " + asNumericPrimitive(r, "double") + ")";
                declareVar(outVar, VarType.simple("Double"), expr, indent, out, scope, declared);
            } else if ("Long".equals(l.type.javaType) || "Long".equals(r.type.javaType)) {
                String expr = "(" + asNumericPrimitive(l, "long") + " " + op + " " + asNumericPrimitive(r, "long") + ")";
                declareVar(outVar, VarType.simple("Long"), expr, indent, out, scope, declared);
            } else {
                String expr = "(" + asNumericPrimitive(l, "int") + " " + op + " " + asNumericPrimitive(r, "int") + ")";
                declareVar(outVar, VarType.simple("Integer"), expr, indent, out, scope, declared);
            }
            return emitNext(node, "next", indent, out, scope, declared, visiting);
        }

        private boolean emitLogicAggregate(
                ServiceOperationSpecDto.ServiceNodeDto node, Map<String, Object> c, String indent,
                StringBuilder out, Map<String, VarType> scope, Set<String> declared, Set<String> visiting
        ) {
            TypedExpr src = resolveExpr(str(c.get("source")), scope);
            String aggOp = str(c.get("aggOp")).isEmpty() ? "count" : str(c.get("aggOp"));
            String field = str(c.get("field"));
            String outVar = str(c.get("output")).isEmpty() ? "total" : str(c.get("output"));

            if ("count".equals(aggOp)) {
                declareVar(outVar, VarType.simple("Long"), "(" + src.code + " != null ? (long) " + src.code + ".size() : 0L)", indent, out, scope, declared);
            } else {
                EntityMeta itemEnt = src.type.entityName != null ? entityMetas.get(src.type.entityName) : null;
                String fieldType = itemEnt != null ? itemEnt.attrJavaTypes.getOrDefault(field, "BigDecimal") : "BigDecimal";
                String getter = itemEnt != null ? itemEnt.name + "::get" + cap(field) : "x -> null";
                implImports.add("java.util.Objects");

                if ("BigDecimal".equals(fieldType)) {
                    implImports.add("java.math.BigDecimal");
                    String expr = switch (aggOp) {
                        case "min" -> src.code + ".stream().map(" + getter + ").filter(Objects::nonNull).min(BigDecimal::compareTo).orElse(BigDecimal.ZERO)";
                        case "max" -> src.code + ".stream().map(" + getter + ").filter(Objects::nonNull).max(BigDecimal::compareTo).orElse(BigDecimal.ZERO)";
                        case "avg" -> {
                            implImports.add("java.math.RoundingMode");
                            yield src.code + ".isEmpty() ? BigDecimal.ZERO : " + src.code + ".stream().map(" + getter
                                    + ").filter(Objects::nonNull).reduce(BigDecimal.ZERO, BigDecimal::add).divide(BigDecimal.valueOf(" + src.code + ".size()), 2, RoundingMode.HALF_UP)";
                        }
                        default -> src.code + ".stream().map(" + getter + ").filter(Objects::nonNull).reduce(BigDecimal.ZERO, BigDecimal::add)";
                    };
                    declareVar(outVar, VarType.simple("BigDecimal"), expr, indent, out, scope, declared);
                } else {
                    String toDouble = "x -> x.get" + cap(field) + "() != null ? x.get" + cap(field) + "().doubleValue() : 0.0";
                    String expr = switch (aggOp) {
                        case "min" -> src.code + ".stream().mapToDouble(" + toDouble + ").min().orElse(0.0)";
                        case "max" -> src.code + ".stream().mapToDouble(" + toDouble + ").max().orElse(0.0)";
                        case "avg" -> src.code + ".stream().mapToDouble(" + toDouble + ").average().orElse(0.0)";
                        default -> src.code + ".stream().mapToDouble(" + toDouble + ").sum()";
                    };
                    declareVar(outVar, VarType.simple("Double"), expr, indent, out, scope, declared);
                }
            }
            return emitNext(node, "next", indent, out, scope, declared, visiting);
        }

        private boolean emitForEach(
                ServiceOperationSpecDto.ServiceNodeDto node, Map<String, Object> c, String indent,
                StringBuilder out, Map<String, VarType> scope, Set<String> declared, Set<String> visiting
        ) {
            TypedExpr listExpr = resolveExpr(str(c.get("list")), scope);
            String itemVar = sanitizeIdentifier(str(c.get("itemVar")).isEmpty() ? "item" : str(c.get("itemVar")));
            String elemType = listExpr.type.entityName != null ? listExpr.type.entityName : "Object";
            VarType itemType = listExpr.type.entityName != null ? VarType.entity(listExpr.type.entityName) : VarType.simple("Object");

            out.append(indent).append("if (").append(listExpr.code).append(" != null) {\n");
            out.append(indent).append("    for (").append(elemType).append(" ").append(itemVar).append(" : ").append(listExpr.code).append(") {\n");
            Map<String, VarType> loopScope = new LinkedHashMap<>(scope);
            loopScope.put(itemVar, itemType);
            Set<String> loopDecl = new LinkedHashSet<>(declared);
            loopDecl.add(itemVar);
            ServiceOperationSpecDto.ServiceNodeDto eachNode = nextNode(node.getId(), "each");
            if (eachNode != null) {
                emitFrom(eachNode, indent + "        ", out, loopScope, loopDecl, new HashSet<>(visiting));
            }
            out.append(indent).append("    }\n");
            out.append(indent).append("}\n");
            return emitNext(node, "done", indent, out, scope, declared, visiting);
        }

        private boolean emitControlThrow(Map<String, Object> c, String indent, StringBuilder out, Map<String, VarType> scope) {
            String errType = str(c.get("errorType"));
            int status = intVal(c.get("httpStatus"), "notFound".equals(errType) ? 404 : 400);
            TypedExpr msg = coerceExpr(resolveExpr(str(c.get("message")), scope), "String");
            if ("notFound".equals(errType) || status == 404) {
                flags[3] = true;
                out.append(indent).append("throw new ResourceNotFoundException(").append(msg.code).append(");\n");
            } else {
                implImports.add(pkg + ".exception.BusinessException");
                implImports.add("org.springframework.http.HttpStatus");
                out.append(indent).append("throw new BusinessException(").append(httpStatusExpr(status)).append(", ").append(msg.code).append(");\n");
            }
            return true;
        }

        private boolean emitControlReturn(Map<String, Object> c, String indent, StringBuilder out, Map<String, VarType> scope) {
            if ("void".equals(ro.returnType)) {
                out.append(indent).append("return;\n");
                return true;
            }
            String rawExpr = str(c.get("returnExpr"));
            if (rawExpr.isEmpty()) {
                out.append(fallbackReturn(indent, scope));
                return true;
            }
            TypedExpr expr = resolveExpr(rawExpr, scope);
            boolean mapWithMapper = boolVal(c.get("mapWithMapper"), false);
            if (mapWithMapper && expr.type.entityName != null && ro.returnType.contains("ResponseDto")) {
                String entName = expr.type.entityName;
                injectedMappers.add(entName);
                String mapper = uncap(entName) + "Mapper";
                if (expr.type.isPage) {
                    out.append(indent).append("return ").append(expr.code).append(".map(").append(mapper).append("::toDto);\n");
                    return true;
                }
                if (expr.type.isList) {
                    out.append(indent).append("return ").append(mapper).append(".toDtoList(").append(expr.code).append(");\n");
                    return true;
                }
                if (!expr.type.isDto) {
                    out.append(indent).append("return ").append(mapper).append(".toDto(").append(expr.code).append(");\n");
                    return true;
                }
            }
            TypedExpr coerced = coerceExpr(expr, ro.returnType);
            out.append(indent).append("return ").append(coerced.code).append(";\n");
            return true;
        }

        private boolean emitControlStop(Map<String, Object> c, String indent, StringBuilder out, Map<String, VarType> scope) {
            if ("error".equals(str(c.get("outcome")))) {
                implImports.add(pkg + ".exception.BusinessException");
                implImports.add("org.springframework.http.HttpStatus");
                TypedExpr msg = coerceExpr(resolveExpr(str(c.get("message")), scope), "String");
                out.append(indent).append("throw new BusinessException(HttpStatus.BAD_REQUEST, ").append(msg.code).append(");\n");
                return true;
            }
            if ("void".equals(ro.returnType)) {
                out.append(indent).append("return;\n");
                return true;
            }
            String res = str(c.get("result"));
            if (!res.isEmpty()) {
                TypedExpr te = coerceExpr(resolveExpr(res, scope), ro.returnType);
                out.append(indent).append("return ").append(te.code).append(";\n");
            } else {
                out.append(fallbackReturn(indent, scope));
            }
            return true;
        }

        private boolean emitHttpRequest(
                ServiceOperationSpecDto.ServiceNodeDto node, Map<String, Object> c, String indent,
                StringBuilder out, Map<String, VarType> scope, Set<String> declared, Set<String> visiting
        ) {
            flags[1] = true;
            implImports.add("java.util.LinkedHashMap");
            implImports.add("java.util.Map");
            String method = str(c.get("method")).isEmpty() ? "GET" : str(c.get("method"));
            TypedExpr url = coerceExpr(resolveExpr(str(c.get("url")), scope), "String");
            String hdrVar = "headers" + (++tempCounter);
            out.append(indent).append("Map<String, String> ").append(hdrVar).append(" = new LinkedHashMap<>();\n");
            @SuppressWarnings("unchecked")
            List<Map<String, Object>> headers = c.get("headers") instanceof List<?> l ? (List<Map<String, Object>>) l : List.of();
            for (Map<String, Object> h : headers) {
                String hn = str(h.get("name"));
                if (hn.isEmpty()) continue;
                TypedExpr hv = coerceExpr(resolveExpr(str(h.get("value")), scope), "String");
                out.append(indent).append(hdrVar).append(".put(").append(jstr(hn)).append(", ").append(hv.code).append(");\n");
            }
            String bodyStr = str(c.get("body"));
            String bodyExpr = (!bodyStr.isEmpty() && !"GET".equalsIgnoreCase(method) && !"DELETE".equalsIgnoreCase(method))
                    ? coerceExpr(resolveExpr(bodyStr, scope), "String").code
                    : "null";
            String outVar = str(c.get("output")).isEmpty() ? "response" : str(c.get("output"));
            String actualVar = declareVar(outVar, VarType.httpResult(),
                    "externalHttpClient.send(" + jstr(method) + ", " + url.code + ", " + hdrVar + ", " + bodyExpr + ")",
                    indent, out, scope, declared);

            ServiceOperationSpecDto.ServiceNodeDto okNode = nextNode(node.getId(), "ok");
            ServiceOperationSpecDto.ServiceNodeDto failNode = nextNode(node.getId(), "failed");

            out.append(indent).append("if (").append(actualVar).append(".isOk()) {\n");
            boolean okTerm = okNode != null && emitFrom(okNode, indent + "    ", out, new LinkedHashMap<>(scope), new LinkedHashSet<>(declared), new HashSet<>(visiting));
            boolean failTerm = false;
            if (failNode != null) {
                out.append(indent).append("} else {\n");
                failTerm = emitFrom(failNode, indent + "    ", out, new LinkedHashMap<>(scope), new LinkedHashSet<>(declared), new HashSet<>(visiting));
            }
            out.append(indent).append("}\n");
            return okTerm && failTerm;
        }

        private boolean emitNotifyEmail(
                ServiceOperationSpecDto.ServiceNodeDto node, Map<String, Object> c, String indent,
                StringBuilder out, Map<String, VarType> scope, Set<String> declared, Set<String> visiting
        ) {
            flags[2] = true;
            TypedExpr to = coerceExpr(resolveExpr(str(c.get("to")), scope), "String");
            TypedExpr subj = coerceExpr(resolveExpr(str(c.get("subject")), scope), "String");
            TypedExpr body = coerceExpr(resolveExpr(str(c.get("body")), scope), "String");
            out.append(indent).append("emailService.send(").append(to.code).append(", ").append(subj.code).append(", ").append(body.code).append(");\n");
            return emitNext(node, "next", indent, out, scope, declared, visiting);
        }

        // ───────────────────────── Expression & Type Coercion ─────────────────────────

        private TypedExpr resolveExpr(String raw, Map<String, VarType> scope) {
            if (raw == null || raw.isEmpty()) {
                return new TypedExpr("\"\"", VarType.simple("String"), true, "");
            }
            String trimmed = raw.trim();
            Matcher single = SINGLE_PLACEHOLDER_RE.matcher(trimmed);
            if (single.matches()) {
                return resolvePath(single.group(1).trim(), scope);
            }
            if (PLACEHOLDER_RE.matcher(raw).find()) {
                // String interpolation
                Matcher m = PLACEHOLDER_RE.matcher(raw);
                List<String> parts = new ArrayList<>();
                int last = 0;
                while (m.find()) {
                    if (m.start() > last) {
                        parts.add(jstr(raw.substring(last, m.start())));
                    }
                    TypedExpr p = resolvePath(m.group(1).trim(), scope);
                    parts.add("String".equals(p.type.javaType) ? p.code : "String.valueOf(" + p.code + ")");
                    last = m.end();
                }
                if (last < raw.length()) {
                    parts.add(jstr(raw.substring(last)));
                }
                return new TypedExpr(String.join(" + ", parts), VarType.simple("String"), false, null);
            }
            // Raw literal
            if ("true".equals(trimmed) || "false".equals(trimmed)) {
                return new TypedExpr(trimmed, VarType.simple("Boolean"), true, trimmed);
            }
            if (trimmed.matches("-?\\d+")) {
                return new TypedExpr(trimmed, VarType.simple("Integer"), true, trimmed);
            }
            if (trimmed.matches("-?\\d+\\.\\d+")) {
                implImports.add("java.math.BigDecimal");
                return new TypedExpr("new BigDecimal(" + jstr(trimmed) + ")", VarType.simple("BigDecimal"), true, trimmed);
            }
            return new TypedExpr(jstr(raw), VarType.simple("String"), true, raw);
        }

        private TypedExpr resolvePath(String path, Map<String, VarType> scope) {
            if ("now".equals(path)) {
                implImports.add("java.time.LocalDateTime");
                return new TypedExpr("LocalDateTime.now()", VarType.simple("LocalDateTime"), false, null);
            }
            if ("today".equals(path)) {
                implImports.add("java.time.LocalDate");
                return new TypedExpr("LocalDate.now()", VarType.simple("LocalDate"), false, null);
            }
            String[] segs = path.split("\\.");
            String root = segs[0].trim();
            VarType curType = scope.get(root);
            if (curType == null) {
                return new TypedExpr(jstr(path), VarType.simple("String"), true, path);
            }
            StringBuilder expr = new StringBuilder(root);
            for (int i = 1; i < segs.length; i++) {
                String seg = segs[i].trim();
                if ("ExternalHttpClient.HttpResult".equals(curType.javaType)) {
                    if ("status".equals(seg)) {
                        expr.append(".status()");
                        curType = VarType.simple("Integer");
                    } else if ("body".equals(seg)) {
                        expr.append(".body()");
                        curType = VarType.simple("Object");
                    }
                    continue;
                }
                if (!curType.customFields.isEmpty()) {
                    String ft = curType.customFields.getOrDefault(seg, "Object");
                    expr.append(".get").append(cap(seg)).append("()");
                    curType = VarType.simple(ft);
                    continue;
                }
                if (curType.entityName != null) {
                    EntityMeta ent = entityMetas.get(curType.entityName);
                    if (ent != null) {
                        // Direct attribute match
                        if (ent.attrJavaTypes.containsKey(seg)) {
                            String jt = ent.attrJavaTypes.get(seg);
                            if (ent.enumValuesByAttr.containsKey(seg)) implImports.add(pkg + ".entity." + jt);
                            addJdkImport(implImports, jt);
                            expr.append(".get").append(cap(seg)).append("()");
                            curType = VarType.simple(jt);
                            continue;
                        }
                        // RequestDto FK field (e.g. dto.customerId or dto.customer)
                        if (curType.isDto && curType.javaType.endsWith("RequestDto")) {
                            if (seg.endsWith("Id")) {
                                String relName = seg.substring(0, seg.length() - 2);
                                RelationMeta rel = ent.relationsByField.get(relName);
                                if (rel != null) {
                                    expr.append(".get").append(cap(seg)).append("()");
                                    addJdkImport(implImports, rel.targetIdType);
                                    curType = VarType.simple(rel.targetIdType);
                                    continue;
                                }
                            }
                            RelationMeta rel = ent.relationsByField.get(seg);
                            if (rel != null && !rel.isCollection) {
                                expr.append(".get").append(cap(seg)).append("Id()");
                                addJdkImport(implImports, rel.targetIdType);
                                curType = VarType.simple(rel.targetIdType);
                                continue;
                            }
                        }
                        // Entity / ResponseDto relation traversal (e.g. order.customer.email)
                        RelationMeta rel = ent.relationsByField.get(seg);
                        if (rel != null) {
                            expr.append(".get").append(cap(seg)).append("()");
                            if (rel.isCollection) {
                                implImports.add("java.util.List");
                                curType = VarType.listOf(rel.targetType, rel.targetType);
                            } else {
                                curType = VarType.entity(rel.targetType);
                            }
                            continue;
                        }
                    }
                }
                if (curType.javaType.startsWith("Map<")) {
                    expr = new StringBuilder(expr + ".get(" + jstr(seg) + ")");
                    curType = VarType.simple("Object");
                } else {
                    expr.append(".get").append(cap(seg)).append("()");
                    curType = VarType.simple("Object");
                }
            }
            return new TypedExpr(expr.toString(), curType, false, null);
        }

        private TypedExpr coerceExpr(TypedExpr e, String targetType) {
            if (targetType == null || targetType.isEmpty() || "Object".equals(targetType) || targetType.equals(e.type.javaType)) {
                return e;
            }
            addJdkImport(implImports, targetType);

            // Enum literal or conversion
            for (EntityMeta em : entityMetas.values()) {
                for (Map.Entry<String, String> entry : em.attrJavaTypes.entrySet()) {
                    if (targetType.equals(entry.getValue()) && em.enumValuesByAttr.containsKey(entry.getKey())) {
                        implImports.add(pkg + ".entity." + targetType);
                        Set<String> vals = em.enumValuesByAttr.get(entry.getKey());
                        if (e.isLiteral && e.rawLiteral != null && vals.contains(e.rawLiteral.trim())) {
                            return new TypedExpr(targetType + "." + e.rawLiteral.trim(), VarType.simple(targetType), true, e.rawLiteral.trim());
                        }
                        return new TypedExpr(targetType + ".valueOf(String.valueOf(" + e.code + "))", VarType.simple(targetType), false, null);
                    }
                }
            }

            return switch (targetType) {
                case "String" -> {
                    if (e.isLiteral && e.rawLiteral != null) {
                        yield new TypedExpr(jstr(e.rawLiteral), VarType.simple("String"), true, e.rawLiteral);
                    }
                    yield new TypedExpr("String.valueOf(" + e.code + ")", VarType.simple("String"), false, null);
                }
                case "Long" -> {
                    if (e.isLiteral && e.rawLiteral != null && e.rawLiteral.matches("-?\\d+")) {
                        yield new TypedExpr(e.rawLiteral + "L", VarType.simple("Long"), true, e.rawLiteral);
                    }
                    if ("Integer".equals(e.type.javaType) || "Double".equals(e.type.javaType) || "BigDecimal".equals(e.type.javaType)) {
                        yield new TypedExpr("(" + e.code + " != null ? " + e.code + ".longValue() : null)", VarType.simple("Long"), false, null);
                    }
                    yield new TypedExpr("Long.valueOf(String.valueOf(" + e.code + "))", VarType.simple("Long"), false, null);
                }
                case "Integer" -> {
                    if (e.isLiteral && e.rawLiteral != null && e.rawLiteral.matches("-?\\d+")) {
                        yield new TypedExpr(e.rawLiteral, VarType.simple("Integer"), true, e.rawLiteral);
                    }
                    if ("Long".equals(e.type.javaType) || "Double".equals(e.type.javaType) || "BigDecimal".equals(e.type.javaType)) {
                        yield new TypedExpr("(" + e.code + " != null ? " + e.code + ".intValue() : null)", VarType.simple("Integer"), false, null);
                    }
                    yield new TypedExpr("Integer.valueOf(String.valueOf(" + e.code + "))", VarType.simple("Integer"), false, null);
                }
                case "Double" -> {
                    if (e.isLiteral && e.rawLiteral != null && e.rawLiteral.matches("-?\\d+(\\.\\d+)?")) {
                        yield new TypedExpr(e.rawLiteral.contains(".") ? e.rawLiteral : e.rawLiteral + ".0", VarType.simple("Double"), true, e.rawLiteral);
                    }
                    if ("Integer".equals(e.type.javaType) || "Long".equals(e.type.javaType) || "BigDecimal".equals(e.type.javaType)) {
                        yield new TypedExpr("(" + e.code + " != null ? " + e.code + ".doubleValue() : null)", VarType.simple("Double"), false, null);
                    }
                    yield new TypedExpr("Double.valueOf(String.valueOf(" + e.code + "))", VarType.simple("Double"), false, null);
                }
                case "BigDecimal" -> {
                    implImports.add("java.math.BigDecimal");
                    yield new TypedExpr(asBigDecimal(e), VarType.simple("BigDecimal"), false, null);
                }
                case "Boolean" -> {
                    if (e.isLiteral && ("true".equalsIgnoreCase(e.rawLiteral) || "false".equalsIgnoreCase(e.rawLiteral))) {
                        yield new TypedExpr(e.rawLiteral.toLowerCase(Locale.ROOT), VarType.simple("Boolean"), true, e.rawLiteral);
                    }
                    yield new TypedExpr("Boolean.valueOf(String.valueOf(" + e.code + "))", VarType.simple("Boolean"), false, null);
                }
                case "UUID" -> {
                    implImports.add("java.util.UUID");
                    yield new TypedExpr("UUID.fromString(String.valueOf(" + e.code + "))", VarType.simple("UUID"), false, null);
                }
                case "LocalDate" -> {
                    implImports.add("java.time.LocalDate");
                    yield new TypedExpr("LocalDate.parse(String.valueOf(" + e.code + "))", VarType.simple("LocalDate"), false, null);
                }
                case "LocalDateTime" -> {
                    implImports.add("java.time.LocalDateTime");
                    yield new TypedExpr("LocalDateTime.parse(String.valueOf(" + e.code + "))", VarType.simple("LocalDateTime"), false, null);
                }
                default -> e;
            };
        }

        private String asBigDecimal(TypedExpr e) {
            implImports.add("java.math.BigDecimal");
            if ("BigDecimal".equals(e.type.javaType)) return e.code;
            if (e.isLiteral && e.rawLiteral != null && e.rawLiteral.matches("-?\\d+(\\.\\d+)?")) {
                return "new BigDecimal(" + jstr(e.rawLiteral) + ")";
            }
            if ("Integer".equals(e.type.javaType) || "Long".equals(e.type.javaType)) {
                return "BigDecimal.valueOf(" + e.code + ")";
            }
            if ("Double".equals(e.type.javaType)) {
                return "BigDecimal.valueOf(" + e.code + ")";
            }
            return "new BigDecimal(String.valueOf(" + e.code + "))";
        }

        private String asNumericPrimitive(TypedExpr e, String prim) {
            if ("int".equals(prim)) {
                if (e.isLiteral && e.rawLiteral != null && e.rawLiteral.matches("-?\\d+")) return e.rawLiteral;
                if ("Integer".equals(e.type.javaType)) return e.code;
                if ("Long".equals(e.type.javaType) || "Double".equals(e.type.javaType) || "BigDecimal".equals(e.type.javaType)) {
                    return e.code + ".intValue()";
                }
                return "Integer.parseInt(String.valueOf(" + e.code + "))";
            }
            if ("long".equals(prim)) {
                if (e.isLiteral && e.rawLiteral != null && e.rawLiteral.matches("-?\\d+")) return e.rawLiteral + "L";
                if ("Long".equals(e.type.javaType) || "Integer".equals(e.type.javaType)) return e.code;
                return "Long.parseLong(String.valueOf(" + e.code + "))";
            }
            if (e.isLiteral && e.rawLiteral != null && e.rawLiteral.matches("-?\\d+(\\.\\d+)?")) {
                return e.rawLiteral.contains(".") ? e.rawLiteral : e.rawLiteral + ".0";
            }
            if ("Double".equals(e.type.javaType) || "Integer".equals(e.type.javaType) || "Long".equals(e.type.javaType)) {
                return e.code;
            }
            return "Double.parseDouble(String.valueOf(" + e.code + "))";
        }

        private VarType inferTypeFromString(String t) {
            if (t.startsWith("List<") && t.endsWith(">")) {
                String inner = t.substring(5, t.length() - 1);
                String ent = inner.endsWith("ResponseDto") ? inner.substring(0, inner.length() - "ResponseDto".length()) : inner;
                return VarType.listOf(inner, entityMetas.containsKey(ent) ? ent : null);
            }
            if (t.startsWith("Page<") && t.endsWith(">")) {
                String inner = t.substring(5, t.length() - 1);
                String ent = inner.endsWith("ResponseDto") ? inner.substring(0, inner.length() - "ResponseDto".length()) : inner;
                return VarType.pageOf(inner, entityMetas.containsKey(ent) ? ent : null);
            }
            if (t.endsWith("ResponseDto")) {
                String ent = t.substring(0, t.length() - "ResponseDto".length());
                if (entityMetas.containsKey(ent)) return VarType.entityDto(t, ent);
            }
            if (entityMetas.containsKey(t)) return VarType.entity(t);
            return VarType.simple(t);
        }

        private String fallbackReturn(String indent, Map<String, VarType> scope) {
            if ("void".equals(ro.returnType)) return "";
            if ("Map<String, Object>".equals(ro.returnType)) {
                implImports.add("java.util.Map");
                return indent + "return Map.of(\"status\", \"ok\");\n";
            }
            return indent + "return null;\n";
        }
    }

    // ───────────────────────── Controllers ─────────────────────────

    private static String emitRestController(
            DiagramDto diagram,
            String pkg,
            ServiceSpecDto svc,
            String serviceClassName,
            String controllerClassName,
            EntityMeta boundEntity,
            List<ResolvedOp> restOps,
            Map<String, EntityMeta> entityMetas,
            Set<String> customDtos
    ) {
        Set<String> imports = new TreeSet<>();
        imports.add(pkg + ".service." + serviceClassName);
        imports.add("lombok.RequiredArgsConstructor");
        imports.add("org.springframework.http.HttpStatus");
        imports.add("org.springframework.http.ResponseEntity");
        imports.add("org.springframework.web.bind.annotation.*");

        boolean openApi = diagram.isOpenApiSupport();
        if (openApi) {
            imports.add("io.swagger.v3.oas.annotations.Operation");
            imports.add("io.swagger.v3.oas.annotations.tags.Tag");
        }

        boolean usesJobs = restOps.stream().anyMatch(ro -> ro.spec.getBackgroundJob() != null && ro.spec.getBackgroundJob().isEnabled());
        if (usesJobs) {
            imports.add(pkg + ".service.jobs.WorkflowJob");
            imports.add(pkg + ".service.jobs.WorkflowJobService");
            imports.add("com.fasterxml.jackson.databind.ObjectMapper");
            imports.add("jakarta.annotation.PostConstruct");
            imports.add("java.util.Map");
        }

        String svcField = uncap(serviceClassName);
        StringBuilder methods = new StringBuilder();
        StringBuilder jobRegs = new StringBuilder();

        for (ResolvedOp ro : restOps) {
            ServiceOperationSpecDto.OperationExposureDto exp = ro.spec.getExposure();
            String httpMethod = exp.getHttpMethod() != null ? exp.getHttpMethod().toUpperCase(Locale.ROOT) : "POST";
            String subPath = exp.getSubPath() != null ? exp.getSubPath().trim() : "";
            String mappingAnn = switch (httpMethod) {
                case "GET" -> "@GetMapping";
                case "PUT" -> "@PutMapping";
                case "PATCH" -> "@PatchMapping";
                case "DELETE" -> "@DeleteMapping";
                default -> "@PostMapping";
            };
            if (!subPath.isEmpty() && !"/".equals(subPath)) {
                String cleanSub = subPath.startsWith("/") ? subPath : "/" + subPath;
                mappingAnn += "(" + jstr(cleanSub) + ")";
            }

            addTypeImports(imports, pkg, ro.returnType, entityMetas, customDtos);
            List<String> ctrlParams = new ArrayList<>();
            List<String> callArgs = new ArrayList<>();
            for (ServiceOperationSpecDto.MethodParamDto p : ro.params) {
                addTypeImports(imports, pkg, p.getType(), entityMetas, customDtos);
                String pn = sanitizeIdentifier(p.getName());
                callArgs.add(pn);
                String src = p.getSource() != null ? p.getSource().toLowerCase(Locale.ROOT) : "body";
                switch (src) {
                    case "path" -> ctrlParams.add("@PathVariable " + p.getType() + " " + pn);
                    case "query" -> ctrlParams.add("@RequestParam(required = " + p.isRequired() + ") " + p.getType() + " " + pn);
                    case "pageable" -> {
                        imports.add("org.springframework.data.web.PageableDefault");
                        ctrlParams.add("@PageableDefault(size = 20) Pageable " + pn);
                    }
                    default -> {
                        imports.add("jakarta.validation.Valid");
                        ctrlParams.add("@Valid @RequestBody " + p.getType() + " " + pn);
                    }
                }
            }

            methods.append("    ").append(mappingAnn).append("\n");
            if (openApi) {
                String summary = exp.getOpenApiSummary() != null && !exp.getOpenApiSummary().isBlank()
                        ? exp.getOpenApiSummary()
                        : (ro.spec.getName() != null ? ro.spec.getName() : ro.methodName);
                methods.append("    @Operation(summary = ").append(jstr(summary)).append(")\n");
            }

            boolean isAsync = ro.spec.getBackgroundJob() != null && ro.spec.getBackgroundJob().isEnabled();
            if (isAsync) {
                String jobKey = serviceClassName + "." + ro.methodName;
                int maxRetries = ro.spec.getBackgroundJob().getMaxRetries() != null ? ro.spec.getBackgroundJob().getMaxRetries() : 3;
                // Register job handler
                if (ro.params.isEmpty()) {
                    jobRegs.append("        workflowJobService.register(").append(jstr(jobKey)).append(", json -> {\n");
                    if ("void".equals(ro.returnType)) {
                        jobRegs.append("            ").append(svcField).append(".").append(ro.methodName).append("();\n")
                                .append("            return Map.of(\"status\", \"completed\");\n");
                    } else {
                        jobRegs.append("            return ").append(svcField).append(".").append(ro.methodName).append("();\n");
                    }
                    jobRegs.append("        }, ").append(maxRetries).append(");\n");
                } else {
                    ServiceOperationSpecDto.MethodParamDto first = ro.params.get(0);
                    jobRegs.append("        workflowJobService.register(").append(jstr(jobKey)).append(", json -> {\n")
                            .append("            try {\n")
                            .append("                ").append(first.getType()).append(" arg = objectMapper.readValue(json, ")
                            .append(first.getType()).append(".class);\n");
                    if ("void".equals(ro.returnType)) {
                        jobRegs.append("                ").append(svcField).append(".").append(ro.methodName).append("(arg);\n")
                                .append("                return Map.of(\"status\", \"completed\");\n");
                    } else {
                        jobRegs.append("                return ").append(svcField).append(".").append(ro.methodName).append("(arg);\n");
                    }
                    jobRegs.append("            } catch (Exception ex) { throw new RuntimeException(ex); }\n")
                            .append("        }, ").append(maxRetries).append(");\n");
                }

                String payloadArg = callArgs.isEmpty() ? "Map.of()" : callArgs.get(0);
                methods.append("    public ResponseEntity<Map<String, Object>> ").append(ro.methodName)
                        .append("(").append(String.join(", ", ctrlParams)).append(") {\n")
                        .append("        WorkflowJob job = workflowJobService.enqueue(").append(jstr(jobKey)).append(", ").append(payloadArg).append(");\n")
                        .append("        return ResponseEntity.status(HttpStatus.ACCEPTED).body(Map.of(\"jobId\", job.getId(), \"status\", job.getStatus().name()));\n")
                        .append("    }\n\n");
            } else if ("void".equals(ro.returnType)) {
                methods.append("    public ResponseEntity<Void> ").append(ro.methodName)
                        .append("(").append(String.join(", ", ctrlParams)).append(") {\n")
                        .append("        ").append(svcField).append(".").append(ro.methodName)
                        .append("(").append(String.join(", ", callArgs)).append(");\n")
                        .append("        return ResponseEntity.noContent().build();\n")
                        .append("    }\n\n");
            } else {
                int status = exp.getStatusCode() != null ? exp.getStatusCode() : ("POST".equals(httpMethod) && "create".equals(ro.spec.getCrudRole()) ? 201 : 200);
                String respExpr = status == 201
                        ? "ResponseEntity.status(HttpStatus.CREATED).body(" + svcField + "." + ro.methodName + "(" + String.join(", ", callArgs) + "))"
                        : "ResponseEntity.ok(" + svcField + "." + ro.methodName + "(" + String.join(", ", callArgs) + "))";
                methods.append("    public ResponseEntity<").append(ro.returnType).append("> ").append(ro.methodName)
                        .append("(").append(String.join(", ", ctrlParams)).append(") {\n")
                        .append("        return ").append(respExpr).append(";\n")
                        .append("    }\n\n");
            }
        }

        String basePath = sanitizePath(svc.getBasePath());
        if (basePath.isEmpty()) {
            basePath = boundEntity != null
                    ? "/api/" + boundEntity.name.toLowerCase(Locale.ROOT) + "s"
                    : "/api/" + uncap(resolveControllerBaseName(svc, serviceClassName)).toLowerCase(Locale.ROOT);
        }

        String tagLine = openApi
                ? "@Tag(name = " + jstr(boundEntity != null ? boundEntity.name : serviceClassName) + ")\n"
                : "";
        String extraFields = usesJobs
                ? "    private final WorkflowJobService workflowJobService;\n    private final ObjectMapper objectMapper;\n"
                : "";
        String postConstruct = usesJobs
                ? "\n    @PostConstruct\n    void registerJobs() {\n" + jobRegs + "    }\n\n"
                : "\n";

        StringBuilder impStr = new StringBuilder();
        for (String i : imports) impStr.append("import ").append(i).append(";\n");

        return """
                package %s.controller;

                %s
                @RestController
                @RequestMapping(%s)
                @RequiredArgsConstructor
                @CrossOrigin(origins = "*")
                %spublic class %s {

                    private final %s %s;
                %s%s%s}
                """.formatted(
                pkg, impStr.toString(), jstr(basePath), tagLine,
                controllerClassName, serviceClassName, svcField,
                extraFields, postConstruct, methods.toString()
        );
    }

    private static String emitWebhookController(
            String pkg,
            ServiceSpecDto svc,
            String serviceClassName,
            String webhookControllerClassName,
            List<ResolvedOp> webhookOps,
            Map<String, EntityMeta> entityMetas,
            Set<String> customDtos
    ) {
        Set<String> imports = new TreeSet<>();
        imports.add(pkg + ".service." + serviceClassName);
        imports.add("lombok.RequiredArgsConstructor");
        imports.add("org.springframework.http.HttpStatus");
        imports.add("org.springframework.http.ResponseEntity");
        imports.add("org.springframework.web.bind.annotation.*");
        imports.add("java.util.Map");

        boolean usesSecrets = webhookOps.stream()
                .anyMatch(ro -> ro.spec.getExposure().getWebhookSecret() != null && !ro.spec.getExposure().getWebhookSecret().isBlank());
        if (usesSecrets) {
            imports.add(pkg + ".service.support.ServiceWebhookProperties");
        }

        String svcField = uncap(serviceClassName);
        StringBuilder methods = new StringBuilder();
        for (ResolvedOp ro : webhookOps) {
            ServiceOperationSpecDto.OperationExposureDto exp = ro.spec.getExposure();
            String path = sanitizePath(exp.getWebhookPath());
            if (path.isEmpty()) path = "/webhooks/" + ro.methodName;
            boolean hasSecret = exp.getWebhookSecret() != null && !exp.getWebhookSecret().isBlank();
            String secretKey = webhookKey(svc.getName(), ro.methodName);

            List<String> params = new ArrayList<>();
            List<String> callArgs = new ArrayList<>();
            if (hasSecret) {
                params.add("@RequestHeader(value = \"X-Webhook-Secret\", required = false) String providedSecret");
            }
            for (ServiceOperationSpecDto.MethodParamDto p : ro.params) {
                addTypeImports(imports, pkg, p.getType(), entityMetas, customDtos);
                String pn = sanitizeIdentifier(p.getName());
                params.add("@RequestBody(required = false) " + p.getType() + " " + pn);
                callArgs.add(pn);
            }

            methods.append("    @PostMapping(").append(jstr(path)).append(")\n");
            methods.append("    public ResponseEntity<?> ").append(ro.methodName)
                    .append("(").append(String.join(", ", params)).append(") {\n");
            if (hasSecret) {
                methods.append("        if (!webhookProperties.secretMatches(").append(jstr(secretKey)).append(", providedSecret)) {\n")
                        .append("            return ResponseEntity.status(HttpStatus.UNAUTHORIZED).body(Map.of(\"error\", \"Invalid webhook secret\"));\n")
                        .append("        }\n");
            }
            if ("void".equals(ro.returnType)) {
                methods.append("        ").append(svcField).append(".").append(ro.methodName)
                        .append("(").append(String.join(", ", callArgs)).append(");\n")
                        .append("        return ResponseEntity.ok(Map.of(\"status\", \"received\"));\n");
            } else {
                methods.append("        return ResponseEntity.ok(").append(svcField).append(".").append(ro.methodName)
                        .append("(").append(String.join(", ", callArgs)).append("));\n");
            }
            methods.append("    }\n\n");
        }

        String propsField = usesSecrets ? "    private final ServiceWebhookProperties webhookProperties;\n" : "";
        StringBuilder impStr = new StringBuilder();
        for (String i : imports) impStr.append("import ").append(i).append(";\n");

        return """
                package %s.controller;

                %s
                @RestController
                @RequiredArgsConstructor
                @CrossOrigin(origins = "*")
                public class %s {

                    private final %s %s;
                %s
                %s}
                """.formatted(pkg, impStr.toString(), webhookControllerClassName, serviceClassName, svcField, propsField, methods.toString());
    }

    // ───────────────────────── Unit Test Emitter ─────────────────────────

    private static String emitServiceImplTest(
            String pkg,
            String serviceClassName,
            String implClassName,
            EntityMeta boundEntity,
            List<ResolvedOp> ops,
            Set<String> injectedRepos,
            Set<String> injectedMappers,
            Set<String> injectedPeerServices,
            Set<String> injectedStateMachines,
            boolean usesHttp,
            boolean usesMail
    ) {
        Set<String> imports = new TreeSet<>();
        imports.add(pkg + ".service.impl." + implClassName);
        imports.add("org.junit.jupiter.api.Test");
        imports.add("org.junit.jupiter.api.extension.ExtendWith");
        imports.add("org.mockito.InjectMocks");
        imports.add("org.mockito.Mock");
        imports.add("org.mockito.junit.jupiter.MockitoExtension");
        imports.add("static org.junit.jupiter.api.Assertions.*");

        for (String r : injectedRepos) {
            imports.add(pkg + ".repository." + r + "Repository");
            imports.add(pkg + ".entity." + r);
        }
        for (String m : injectedMappers) {
            imports.add(pkg + ".mapper." + m + "Mapper");
            imports.add(pkg + ".dto." + m + "RequestDto");
            imports.add(pkg + ".dto." + m + "ResponseDto");
        }
        for (String p : injectedPeerServices) imports.add(pkg + ".service." + p);
        for (String s : injectedStateMachines) imports.add(pkg + ".service.statemachine." + s);
        if (usesHttp) imports.add(pkg + ".service.support.ExternalHttpClient");
        if (usesMail) imports.add(pkg + ".service.support.EmailService");

        StringBuilder mocks = new StringBuilder();
        for (String r : injectedRepos) {
            mocks.append("    @Mock\n    private ").append(r).append("Repository ").append(uncap(r)).append("Repository;\n\n");
        }
        for (String m : injectedMappers) {
            mocks.append("    @Mock\n    private ").append(m).append("Mapper ").append(uncap(m)).append("Mapper;\n\n");
        }
        for (String p : injectedPeerServices) {
            mocks.append("    @Mock\n    private ").append(p).append(" ").append(uncap(p)).append(";\n\n");
        }
        for (String s : injectedStateMachines) {
            mocks.append("    @Mock\n    private ").append(s).append(" ").append(uncap(s)).append(";\n\n");
        }
        if (usesHttp) mocks.append("    @Mock\n    private ExternalHttpClient externalHttpClient;\n\n");
        if (usesMail) mocks.append("    @Mock\n    private EmailService emailService;\n\n");

        String svcVar = uncap(serviceClassName);
        StringBuilder tests = new StringBuilder();
        boolean hasUntouchedCrudTest = false;

        if (boundEntity != null) {
            String E = boundEntity.name;
            String repo = uncap(E) + "Repository";
            String mapper = uncap(E) + "Mapper";
            String sampleId = sampleIdLiteral(boundEntity.pkType);
            if ("UUID".equals(boundEntity.pkType)) imports.add("java.util.UUID");

            for (ResolvedOp ro : ops) {
                if (!ro.untouchedCrud) continue;
                hasUntouchedCrudTest = true;
                imports.add("static org.mockito.Mockito.*");
                switch (ro.spec.getCrudRole()) {
                    case "getAll" -> {
                        imports.add("org.springframework.data.domain.Page");
                        imports.add("org.springframework.data.domain.PageImpl");
                        imports.add("org.springframework.data.domain.PageRequest");
                        imports.add("org.springframework.data.domain.Pageable");
                        imports.add("java.util.List");
                        imports.add("static org.mockito.ArgumentMatchers.any");
                        tests.append("""
                                    @Test
                                    void testGetAll() {
                                        Pageable pageable = PageRequest.of(0, 10);
                                        %s entity = new %s();
                                        Page<%s> page = new PageImpl<>(List.of(entity));
                                        when(%s.findAll(pageable)).thenReturn(page);
                                        when(%s.toDto(any(%s.class))).thenReturn(new %sResponseDto());

                                        Page<%sResponseDto> result = %s.getAll(pageable);

                                        assertNotNull(result);
                                        assertEquals(1, result.getTotalElements());
                                        verify(%s, times(1)).findAll(pageable);
                                    }

                                """.formatted(E, E, E, repo, mapper, E, E, E, svcVar, repo));
                    }
                    case "getById" -> {
                        imports.add("java.util.Optional");
                        imports.add(pkg + ".exception.ResourceNotFoundException");
                        tests.append("""
                                    @Test
                                    void testGetById_Success() {
                                        %s id = %s;
                                        %s entity = new %s();
                                        when(%s.findById(id)).thenReturn(Optional.of(entity));
                                        when(%s.toDto(entity)).thenReturn(new %sResponseDto());

                                        %sResponseDto result = %s.getById(id);

                                        assertNotNull(result);
                                        verify(%s, times(1)).findById(id);
                                    }

                                    @Test
                                    void testGetById_NotFound() {
                                        %s id = %s;
                                        when(%s.findById(id)).thenReturn(Optional.empty());
                                        assertThrows(ResourceNotFoundException.class, () -> %s.getById(id));
                                    }

                                """.formatted(boundEntity.pkType, sampleId, E, E, repo, mapper, E, E, svcVar, repo,
                                boundEntity.pkType, sampleId, repo, svcVar));
                    }
                    case "create" -> tests.append("""
                                    @Test
                                    void testCreate() {
                                        %sRequestDto dto = new %sRequestDto();
                                        %s entity = new %s();
                                        %s saved = new %s();
                                        when(%s.toEntity(dto)).thenReturn(entity);
                                        when(%s.save(entity)).thenReturn(saved);
                                        when(%s.toDto(saved)).thenReturn(new %sResponseDto());

                                        %sResponseDto result = %s.create(dto);

                                        assertNotNull(result);
                                        verify(%s, times(1)).save(entity);
                                    }

                                """.formatted(E, E, E, E, E, E, mapper, repo, mapper, E, E, svcVar, repo));
                    case "update" -> {
                        imports.add("java.util.Optional");
                        tests.append("""
                                    @Test
                                    void testUpdate_Success() {
                                        %s id = %s;
                                        %sRequestDto dto = new %sRequestDto();
                                        %s entity = new %s();
                                        %s saved = new %s();
                                        when(%s.findById(id)).thenReturn(Optional.of(entity));
                                        when(%s.save(entity)).thenReturn(saved);
                                        when(%s.toDto(saved)).thenReturn(new %sResponseDto());

                                        %sResponseDto result = %s.update(id, dto);

                                        assertNotNull(result);
                                        verify(%s, times(1)).updateEntityFromDto(dto, entity);
                                    }

                                """.formatted(boundEntity.pkType, sampleId, E, E, E, E, E, E, repo, repo, mapper, E, E, svcVar, mapper));
                    }
                    case "delete" -> {
                        imports.add(pkg + ".exception.ResourceNotFoundException");
                        tests.append("""
                                    @Test
                                    void testDelete_Success() {
                                        %s id = %s;
                                        when(%s.existsById(id)).thenReturn(true);

                                        %s.delete(id);

                                        verify(%s, times(1)).deleteById(id);
                                    }

                                    @Test
                                    void testDelete_NotFound() {
                                        %s id = %s;
                                        when(%s.existsById(id)).thenReturn(false);
                                        assertThrows(ResourceNotFoundException.class, () -> %s.delete(id));
                                    }

                                """.formatted(boundEntity.pkType, sampleId, repo, svcVar, repo,
                                boundEntity.pkType, sampleId, repo, svcVar));
                    }
                    default -> {}
                }
            }
        }

        if (!hasUntouchedCrudTest) {
            tests.append("""
                        @Test
                        void testServiceInstantiated() {
                            assertNotNull(%s);
                        }

                    """.formatted(svcVar));
        }

        StringBuilder impStr = new StringBuilder();
        for (String i : imports) impStr.append("import ").append(i).append(";\n");

        return """
                package %s.service;

                %s
                @ExtendWith(MockitoExtension.class)
                public class %sTest {

                %s    @InjectMocks
                    private %s %s;

                %s}
                """.formatted(pkg, impStr.toString(), implClassName, mocks.toString(), implClassName, svcVar, tests.toString());
    }

    // ───────────────────────── Helpers ─────────────────────────

    private static String resolveReturnType(ServiceOperationSpecDto op, EntityMeta boundEntity) {
        if (op.getReturnType() != null && !op.getReturnType().isBlank()) {
            return op.getReturnType().trim();
        }
        if (boundEntity != null && op.getCrudRole() != null) {
            return switch (op.getCrudRole()) {
                case "getAll" -> "Page<" + boundEntity.name + "ResponseDto>";
                case "delete" -> "void";
                default -> boundEntity.name + "ResponseDto";
            };
        }
        return "void";
    }

    private static List<ServiceOperationSpecDto.MethodParamDto> resolveParams(ServiceOperationSpecDto op, EntityMeta boundEntity) {
        if (op.getParams() != null && !op.getParams().isEmpty()) {
            return op.getParams();
        }
        if (boundEntity != null && op.getCrudRole() != null) {
            return switch (op.getCrudRole()) {
                case "getAll" -> List.of(new ServiceOperationSpecDto.MethodParamDto("pageable", "Pageable", "pageable", true));
                case "getById", "delete" -> List.of(new ServiceOperationSpecDto.MethodParamDto("id", boundEntity.pkType, "path", true));
                case "create" -> List.of(new ServiceOperationSpecDto.MethodParamDto("dto", boundEntity.name + "RequestDto", "body", true));
                case "update" -> List.of(
                        new ServiceOperationSpecDto.MethodParamDto("id", boundEntity.pkType, "path", true),
                        new ServiceOperationSpecDto.MethodParamDto("dto", boundEntity.name + "RequestDto", "body", true)
                );
                default -> List.of();
            };
        }
        return List.of();
    }

    private static String resolveCustomDtoName(String ctrlBase, String methodName, List<ServiceOperationSpecDto.MethodParamDto> params) {
        for (ServiceOperationSpecDto.MethodParamDto p : params) {
            if ("body".equalsIgnoreCase(p.getSource()) && p.getType() != null && p.getType().endsWith("RequestDto")) {
                return sanitizeClassName(p.getType(), cap(methodName) + "RequestDto");
            }
        }
        return sanitizeClassName(ctrlBase + cap(methodName) + "RequestDto", cap(methodName) + "RequestDto");
    }

    private static void addTypeImports(
            Set<String> imports,
            String pkg,
            String type,
            Map<String, EntityMeta> entityMetas,
            Set<String> customDtos
    ) {
        if (type == null || type.isBlank() || "void".equals(type)) return;
        addJdkImport(imports, type);
        if (type.contains("Pageable")) imports.add("org.springframework.data.domain.Pageable");
        if (type.contains("Page<")) imports.add("org.springframework.data.domain.Page");

        // Extract simple tokens inside generics too (e.g. Page<OrderResponseDto>)
        String[] tokens = type.split("[^A-Za-z0-9_]+");
        for (String tok : tokens) {
            if (tok.isEmpty()) continue;
            if (customDtos.contains(tok)) {
                imports.add(pkg + ".dto." + tok);
            } else if (tok.endsWith("RequestDto")) {
                String ent = tok.substring(0, tok.length() - "RequestDto".length());
                if (entityMetas.containsKey(ent)) imports.add(pkg + ".dto." + tok);
            } else if (tok.endsWith("ResponseDto")) {
                String ent = tok.substring(0, tok.length() - "ResponseDto".length());
                if (entityMetas.containsKey(ent)) imports.add(pkg + ".dto." + tok);
            } else if (entityMetas.containsKey(tok)) {
                imports.add(pkg + ".entity." + tok);
            }
        }
    }

    // The CMS template has a Page entity as well as Spring Data's generic Page<T>.
    private static String qualifyPagination(String source, String pkg) {
        if (source == null || !source.contains("import " + pkg + ".entity.Page;")) return source;
        return source.replace("import org.springframework.data.domain.Page;\n", "")
                .replaceAll("(?<![\\w.])Page<", "org.springframework.data.domain.Page<");
    }

    private static String httpStatusExpr(int code) {
        return switch (code) {
            case 400 -> "HttpStatus.BAD_REQUEST";
            case 401 -> "HttpStatus.UNAUTHORIZED";
            case 403 -> "HttpStatus.FORBIDDEN";
            case 404 -> "HttpStatus.NOT_FOUND";
            case 409 -> "HttpStatus.CONFLICT";
            case 422 -> "HttpStatus.UNPROCESSABLE_ENTITY";
            case 500 -> "HttpStatus.INTERNAL_SERVER_ERROR";
            default -> "HttpStatus.valueOf(" + code + ")";
        };
    }

    private static String sampleIdLiteral(String pkType) {
        return switch (pkType) {
            case "Long" -> "1L";
            case "Integer" -> "1";
            case "UUID" -> "UUID.randomUUID()";
            default -> "\"id\"";
        };
    }

    private static String cap(String s) {
        if (s == null || s.isEmpty()) return "";
        return Character.toUpperCase(s.charAt(0)) + s.substring(1);
    }

    private static String uncap(String s) {
        if (s == null || s.isEmpty()) return "";
        return Character.toLowerCase(s.charAt(0)) + s.substring(1);
    }

    private static String jstr(String s) {
        if (s == null) return "\"\"";
        return "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n").replace("\r", "\\r") + "\"";
    }

    private static String escapeJavadoc(String s) {
        return s.replace("*/", "* /").replace("\r", " ").replace("\n", " ");
    }
}
