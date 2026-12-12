package com.example.scaffy.service.codegen;

import com.example.scaffy.model.DiagramDto;
import com.example.scaffy.model.EntityDto;
import com.example.scaffy.model.ServiceOperationSpecDto;
import com.example.scaffy.model.ServiceSpecDto;
import com.example.scaffy.model.StateMachineSpecDto;

import java.util.*;

/**
 * Analyzes {@link DiagramDto#getServices()} usage and emits minimal, idiomatic Spring Boot support
 * classes strictly on demand (zero unused runtime classes emitted for standard CRUD services).
 */
public final class SpringServiceSupportEmitter {

    private SpringServiceSupportEmitter() {}

    public record ServiceUsageSummary(
            boolean hasServices,
            boolean usesBusinessException,
            boolean usesHttp,
            boolean usesMail,
            boolean usesScheduling,
            boolean usesBackgroundJobs,
            boolean usesWebhooks,
            boolean usesWebhookSecrets,
            boolean usesEntityEvents,
            Set<String> specificationEntities,
            List<String> restBasePaths,
            List<String> secretWebhookPaths,
            List<String> publicWebhookPaths,
            Map<String, String> webhookSecretsByKey,
            List<EntityEventHook> entityEventHooks
    ) {}

    public record EntityEventHook(
            String serviceClassName,
            String methodName,
            String entityName,
            String eventType,
            boolean acceptsEntityParam
    ) {}

    public static ServiceUsageSummary analyze(DiagramDto diagram) {
        List<ServiceSpecDto> services = diagram.getServices();
        if (services == null) {
            return new ServiceUsageSummary(
                    false, false, false, false, false, false, false, false, false,
                    Set.of(), List.of(), List.of(), List.of(), Map.of(), List.of()
            );
        }

        boolean usesBusinessException = false;
        boolean usesHttp = false;
        boolean usesMail = false;
        boolean usesScheduling = false;
        boolean usesBackgroundJobs = diagram.isFeatureEnabled("backgroundJobs");
        boolean usesWebhooks = false;
        boolean usesWebhookSecrets = false;
        boolean usesEntityEvents = false;
        Set<String> specificationEntities = new LinkedHashSet<>();
        List<String> restBasePaths = new ArrayList<>();
        List<String> secretWebhookPaths = new ArrayList<>();
        List<String> publicWebhookPaths = new ArrayList<>();
        Map<String, String> webhookSecretsByKey = new LinkedHashMap<>();
        List<EntityEventHook> entityEventHooks = new ArrayList<>();

        for (ServiceSpecDto svc : services) {
            if (!svc.isEnabled()) continue;
            List<ServiceOperationSpecDto> ops = activeOperations(svc);
            if (ops.isEmpty()) continue;

            boolean hasRestOp = false;
            for (ServiceOperationSpecDto op : ops) {
                ServiceOperationSpecDto.OperationExposureDto exp = op.getExposure();
                String expKind = exp != null && exp.getKind() != null ? exp.getKind() : "internal";

                switch (expKind) {
                    case "rest" -> hasRestOp = true;
                    case "schedule" -> usesScheduling = true;
                    case "webhook" -> {
                        usesWebhooks = true;
                        String path = sanitizePath(exp.getWebhookPath());
                        String secret = exp.getWebhookSecret() != null ? exp.getWebhookSecret().trim() : "";
                        if (!secret.isEmpty()) {
                            usesWebhookSecrets = true;
                            if (!path.isEmpty()) secretWebhookPaths.add(path);
                            String key = webhookKey(svc.getName(), op.getMethodName());
                            webhookSecretsByKey.put(key, secret);
                        } else if (!path.isEmpty()) {
                            publicWebhookPaths.add(path);
                        }
                    }
                    case "entityEvent" -> {
                        if (exp.getEventEntity() != null && !exp.getEventEntity().isBlank()) {
                            usesEntityEvents = true;
                            boolean acceptsEntity = op.getParams() != null && op.getParams().stream()
                                    .anyMatch(p -> exp.getEventEntity().equals(p.getType()));
                            entityEventHooks.add(new EntityEventHook(
                                    sanitizeClassName(svc.getName(), "AppService"),
                                    sanitizeMethodName(op.getMethodName(), op.getName()),
                                    exp.getEventEntity().trim(),
                                    exp.getEventType() != null ? exp.getEventType().trim() : "created",
                                    acceptsEntity
                            ));
                        }
                    }
                    default -> { /* internal */ }
                }

                if (op.getBackgroundJob() != null && op.getBackgroundJob().isEnabled()) {
                    usesBackgroundJobs = true;
                    usesScheduling = true;
                }

                if (op.getNodes() != null) {
                    for (ServiceOperationSpecDto.ServiceNodeDto node : op.getNodes()) {
                        if (node == null || node.getKind() == null) continue;
                        Map<String, Object> cfg = node.getConfig() != null ? node.getConfig() : Map.of();
                        switch (node.getKind()) {
                            case "http.request" -> usesHttp = true;
                            case "notify.email" -> usesMail = true;
                            case "control.throw" -> {
                                String errType = str(cfg.get("errorType"));
                                int status = intVal(cfg.get("httpStatus"), "notFound".equals(errType) ? 404 : 400);
                                if (!"notFound".equals(errType) && status != 404) {
                                    usesBusinessException = true;
                                }
                            }
                            case "control.stop" -> {
                                if ("error".equals(str(cfg.get("outcome")))) {
                                    usesBusinessException = true;
                                }
                            }
                            case "state.transition" -> usesBusinessException = true;
                            case "data.find" -> {
                                String mode = str(cfg.get("mode"));
                                String ent = str(cfg.get("entity"));
                                if (!ent.isEmpty() && ("list".equals(mode) || "first".equals(mode))) {
                                    @SuppressWarnings("unchecked")
                                    List<Object> filters = cfg.get("filters") instanceof List<?> l ? (List<Object>) l : List.of();
                                    String sortField = str(cfg.get("sortField"));
                                    if (!filters.isEmpty() || !sortField.isEmpty()) {
                                        specificationEntities.add(ent);
                                    }
                                }
                            }
                            default -> {}
                        }
                    }
                }
            }

            if (hasRestOp) {
                String bp = sanitizePath(svc.getBasePath());
                if (!bp.isEmpty()) {
                    restBasePaths.add(bp.endsWith("/**") ? bp : bp + "/**");
                }
            }
        }

        return new ServiceUsageSummary(
                true,
                usesBusinessException,
                usesHttp,
                usesMail,
                usesScheduling,
                usesBackgroundJobs,
                usesWebhooks,
                usesWebhookSecrets,
                usesEntityEvents,
                specificationEntities,
                restBasePaths.stream().distinct().toList(),
                secretWebhookPaths.stream().distinct().toList(),
                publicWebhookPaths.stream().distinct().toList(),
                webhookSecretsByKey,
                entityEventHooks
        );
    }

    public static List<ServiceOperationSpecDto> activeOperations(ServiceSpecDto svc) {
        if (svc == null || svc.getOperations() == null) return List.of();
        return svc.getOperations().stream()
                .filter(Objects::nonNull)
                .filter(ServiceOperationSpecDto::isEnabled)
                .toList();
    }

    public static String webhookKey(String serviceName, String methodName) {
        String s = sanitizeClassName(serviceName, "service").toLowerCase(Locale.ROOT);
        String m = sanitizeMethodName(methodName, "hook").toLowerCase(Locale.ROOT);
        return s + "." + m;
    }

    public static String emitBusinessException(String pkg) {
        return """
                package %s.exception;

                import org.springframework.http.HttpStatus;

                /**
                 * Domain / business rule exception mapped to an explicit HTTP status by {@link GlobalExceptionHandler}.
                 */
                public class BusinessException extends RuntimeException {

                    private final HttpStatus status;

                    public BusinessException(HttpStatus status, String message) {
                        super(message);
                        this.status = status != null ? status : HttpStatus.BAD_REQUEST;
                    }

                    public BusinessException(int statusCode, String message) {
                        this(resolveStatus(statusCode), message);
                    }

                    public HttpStatus getStatus() {
                        return status;
                    }

                    private static HttpStatus resolveStatus(int code) {
                        HttpStatus resolved = HttpStatus.resolve(code);
                        return resolved != null ? resolved : HttpStatus.BAD_REQUEST;
                    }
                }
                """.formatted(pkg);
    }

    public static String emitExternalHttpClient(String pkg) {
        return """
                package %s.service.support;

                import com.fasterxml.jackson.databind.ObjectMapper;
                import org.springframework.http.HttpMethod;
                import org.springframework.http.MediaType;
                import org.springframework.stereotype.Component;
                import org.springframework.web.client.RestClient;

                import java.util.Map;

                /**
                 * Lightweight Spring 6 {@link RestClient} wrapper used by service HTTP request steps.
                 */
                @Component
                public class ExternalHttpClient {

                    public record HttpResult(int status, Object body) {
                        public boolean isOk() {
                            return status >= 200 && status < 300;
                        }
                    }

                    private final RestClient restClient;
                    private final ObjectMapper objectMapper;

                    public ExternalHttpClient(ObjectMapper objectMapper) {
                        this.restClient = RestClient.create();
                        this.objectMapper = objectMapper;
                    }

                    public HttpResult send(String method, String url, Map<String, String> headers, Object body) {
                        try {
                            HttpMethod httpMethod = HttpMethod.valueOf(
                                    method != null && !method.isBlank() ? method.toUpperCase() : "GET");
                            RestClient.RequestBodySpec req = restClient.method(httpMethod).uri(url);
                            if (headers != null) {
                                headers.forEach(req::header);
                            }
                            if (body != null && httpMethod != HttpMethod.GET && httpMethod != HttpMethod.DELETE) {
                                req = req.contentType(MediaType.APPLICATION_JSON).body(body);
                            }
                            return req.exchange((request, response) -> {
                                int code = response.getStatusCode().value();
                                String raw = new String(response.getBody().readAllBytes());
                                Object parsed = parseBody(raw);
                                return new HttpResult(code, parsed);
                            });
                        } catch (Exception ex) {
                            return new HttpResult(500, Map.of("error", ex.getMessage() != null ? ex.getMessage() : "HTTP request failed"));
                        }
                    }

                    private Object parseBody(String raw) {
                        if (raw == null || raw.isBlank()) return null;
                        try {
                            return objectMapper.readValue(raw, Object.class);
                        } catch (Exception ignored) {
                            return raw;
                        }
                    }
                }
                """.formatted(pkg);
    }

    public static String emitEmailService(String pkg) {
        return """
                package %s.service.support;

                import org.slf4j.Logger;
                import org.slf4j.LoggerFactory;
                import org.springframework.beans.factory.ObjectProvider;
                import org.springframework.beans.factory.annotation.Value;
                import org.springframework.mail.SimpleMailMessage;
                import org.springframework.mail.javamail.JavaMailSender;
                import org.springframework.stereotype.Service;

                /**
                 * Email delivery helper with safe structured-log fallback when SMTP is not configured.
                 */
                @Service
                public class EmailService {

                    private static final Logger log = LoggerFactory.getLogger(EmailService.class);

                    private final ObjectProvider<JavaMailSender> mailSenderProvider;
                    private final boolean mailEnabled;
                    private final String fromAddress;

                    public EmailService(
                            ObjectProvider<JavaMailSender> mailSenderProvider,
                            @Value("${scaffy.workflows.mail.enabled:false}") boolean mailEnabled,
                            @Value("${scaffy.workflows.mail.from:noreply@example.com}") String fromAddress) {
                        this.mailSenderProvider = mailSenderProvider;
                        this.mailEnabled = mailEnabled;
                        this.fromAddress = fromAddress;
                    }

                    public void send(String to, String subject, String body) {
                        if (to == null || to.isBlank()) {
                            log.warn("Skipping email send because recipient is blank (subject={})", subject);
                            return;
                        }
                        JavaMailSender sender = mailEnabled ? mailSenderProvider.getIfAvailable() : null;
                        if (sender == null) {
                            log.info("[EmailService log-fallback] to={} subject={} body={}", to, subject, body);
                            return;
                        }
                        SimpleMailMessage msg = new SimpleMailMessage();
                        msg.setFrom(fromAddress);
                        msg.setTo(to);
                        msg.setSubject(subject != null ? subject : "");
                        msg.setText(body != null ? body : "");
                        sender.send(msg);
                    }
                }
                """.formatted(pkg);
    }

    public static String emitWebhookProperties(String pkg) {
        return """
                package %s.service.support;

                import org.springframework.boot.context.properties.ConfigurationProperties;
                import org.springframework.stereotype.Component;

                import java.nio.charset.StandardCharsets;
                import java.security.MessageDigest;
                import java.util.HashMap;
                import java.util.Map;

                /**
                 * Holds webhook shared secrets configured via {@code scaffy.webhooks.secrets.*} properties.
                 */
                @Component
                @ConfigurationProperties(prefix = "scaffy.webhooks")
                public class ServiceWebhookProperties {

                    private Map<String, String> secrets = new HashMap<>();

                    public Map<String, String> getSecrets() {
                        return secrets;
                    }

                    public void setSecrets(Map<String, String> secrets) {
                        this.secrets = secrets != null ? secrets : new HashMap<>();
                    }

                    public boolean secretMatches(String key, String provided) {
                        String expected = secrets.get(key);
                        if (expected == null || expected.isBlank() || provided == null) {
                            return false;
                        }
                        return MessageDigest.isEqual(
                                expected.getBytes(StandardCharsets.UTF_8),
                                provided.getBytes(StandardCharsets.UTF_8));
                    }
                }
                """.formatted(pkg);
    }

    public static String emitStateMachineBean(
            String pkg,
            String className,
            String enumType,
            StateMachineSpecDto sm,
            Set<String> validEnumValues
    ) {
        StringBuilder initMap = new StringBuilder();
        Map<String, List<String>> grouped = new LinkedHashMap<>();
        if (sm.getTransitions() != null) {
            for (StateMachineSpecDto.TransitionDto t : sm.getTransitions()) {
                if (t == null || t.getFrom() == null || t.getTo() == null) continue;
                if (!validEnumValues.contains(t.getFrom()) || !validEnumValues.contains(t.getTo())) continue;
                grouped.computeIfAbsent(t.getFrom(), k -> new ArrayList<>()).add(t.getTo());
            }
        }
        for (Map.Entry<String, List<String>> e : grouped.entrySet()) {
            String targets = e.getValue().stream().distinct()
                    .map(v -> enumType + "." + v)
                    .reduce((a, b) -> a + ", " + b)
                    .orElse("");
            if (!targets.isEmpty()) {
                initMap.append("        transitions.put(").append(enumType).append(".").append(e.getKey())
                        .append(", EnumSet.of(").append(targets).append("));\n");
            }
        }
        String initialExpr = (sm.getInitialState() != null && validEnumValues.contains(sm.getInitialState()))
                ? enumType + "." + sm.getInitialState()
                : "null";

        return """
                package %s.service.statemachine;

                import %s.entity.%s;
                import org.springframework.stereotype.Component;

                import java.util.Collections;
                import java.util.EnumMap;
                import java.util.EnumSet;
                import java.util.Map;
                import java.util.Set;

                /**
                 * Reusable transition validator for {@code %s.%s}.
                 */
                @Component
                public class %s {

                    private final Map<%s, Set<%s>> transitions = new EnumMap<>(%s.class);

                    public %s() {
                %s    }

                    public %s initialState() {
                        return %s;
                    }

                    public boolean canTransition(%s from, %s to) {
                        if (to == null) return false;
                        if (from == null) return true;
                        if (from == to) return true;
                        return transitions.getOrDefault(from, Collections.emptySet()).contains(to);
                    }

                    public Set<%s> allowedNextStates(%s from) {
                        if (from == null) return Collections.emptySet();
                        return Collections.unmodifiableSet(transitions.getOrDefault(from, Collections.emptySet()));
                    }
                }
                """.formatted(
                pkg, pkg, enumType,
                sm.getEntity(), sm.getField(),
                className,
                enumType, enumType, enumType,
                className,
                initMap.toString(),
                enumType, initialExpr,
                enumType, enumType,
                enumType, enumType
        );
    }

    public static String emitEventDispatcher(String pkg, List<EntityEventHook> hooks) {
        Set<String> imports = new TreeSet<>();
        imports.add("jakarta.annotation.PostConstruct");
        imports.add("jakarta.persistence.EntityManagerFactory");
        imports.add("org.hibernate.event.service.spi.EventListenerRegistry");
        imports.add("org.hibernate.event.spi.EventType");
        imports.add("org.hibernate.event.spi.PostDeleteEvent");
        imports.add("org.hibernate.event.spi.PostDeleteEventListener");
        imports.add("org.hibernate.event.spi.PostInsertEvent");
        imports.add("org.hibernate.event.spi.PostInsertEventListener");
        imports.add("org.hibernate.event.spi.PostUpdateEvent");
        imports.add("org.hibernate.event.spi.PostUpdateEventListener");
        imports.add("org.hibernate.internal.SessionFactoryImpl");
        imports.add("org.hibernate.persister.entity.EntityPersister");
        imports.add("org.springframework.context.ApplicationContext");
        imports.add("org.springframework.stereotype.Component");
        imports.add("org.springframework.transaction.support.TransactionSynchronization");
        imports.add("org.springframework.transaction.support.TransactionSynchronizationManager");

        for (EntityEventHook hook : hooks) {
            imports.add(pkg + ".entity." + hook.entityName());
            imports.add(pkg + ".service." + hook.serviceClassName());
        }

        StringBuilder dispatchCases = new StringBuilder();
        for (EntityEventHook hook : hooks) {
            String callExpr = hook.acceptsEntityParam()
                    ? "applicationContext.getBean(" + hook.serviceClassName() + ".class)." + hook.methodName() + "((" + hook.entityName() + ") entity);"
                    : "applicationContext.getBean(" + hook.serviceClassName() + ".class)." + hook.methodName() + "();";
            dispatchCases.append("            if (\"").append(hook.eventType()).append("\".equals(eventType) && entity instanceof ")
                    .append(hook.entityName()).append(") {\n")
                    .append("                ").append(callExpr).append("\n")
                    .append("            }\n");
        }

        StringBuilder impStr = new StringBuilder();
        for (String i : imports) impStr.append("import ").append(i).append(";\n");

        return """
                package %s.service.support;

                %s
                /**
                 * Bridges Hibernate entity lifecycle events to service operations exposed as entity events,
                 * running after commit with a re-entrancy depth guard to prevent infinite event loops.
                 */
                @Component
                public class ServiceEventDispatcher
                        implements PostInsertEventListener, PostUpdateEventListener, PostDeleteEventListener {

                    private static final int MAX_DEPTH = 3;
                    private static final ThreadLocal<Integer> DEPTH = ThreadLocal.withInitial(() -> 0);

                    private final EntityManagerFactory entityManagerFactory;
                    private final ApplicationContext applicationContext;

                    public ServiceEventDispatcher(EntityManagerFactory entityManagerFactory, ApplicationContext applicationContext) {
                        this.entityManagerFactory = entityManagerFactory;
                        this.applicationContext = applicationContext;
                    }

                    @PostConstruct
                    public void register() {
                        SessionFactoryImpl sf = entityManagerFactory.unwrap(SessionFactoryImpl.class);
                        EventListenerRegistry registry = sf.getServiceRegistry().getService(EventListenerRegistry.class);
                        registry.getEventListenerGroup(EventType.POST_INSERT).appendListener(this);
                        registry.getEventListenerGroup(EventType.POST_UPDATE).appendListener(this);
                        registry.getEventListenerGroup(EventType.POST_DELETE).appendListener(this);
                    }

                    @Override
                    public void onPostInsert(PostInsertEvent event) {
                        scheduleAfterCommit("created", event.getEntity());
                    }

                    @Override
                    public void onPostUpdate(PostUpdateEvent event) {
                        scheduleAfterCommit("updated", event.getEntity());
                    }

                    @Override
                    public void onPostDelete(PostDeleteEvent event) {
                        scheduleAfterCommit("deleted", event.getEntity());
                    }

                    @Override
                    public boolean requiresPostCommitHandling(EntityPersister persister) {
                        return false;
                    }

                    private void scheduleAfterCommit(String eventType, Object entity) {
                        if (entity == null || DEPTH.get() >= MAX_DEPTH) return;
                        if (TransactionSynchronizationManager.isSynchronizationActive()) {
                            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                                @Override
                                public void afterCommit() {
                                    dispatch(eventType, entity);
                                }
                            });
                        } else {
                            dispatch(eventType, entity);
                        }
                    }

                    private void dispatch(String eventType, Object entity) {
                        int depth = DEPTH.get();
                        if (depth >= MAX_DEPTH) return;
                        DEPTH.set(depth + 1);
                        try {
                %s        } finally {
                            if (depth == 0) DEPTH.remove();
                            else DEPTH.set(depth);
                        }
                    }
                }
                """.formatted(pkg, impStr.toString(), dispatchCases.toString());
    }

    public static String emitSchedulingConfig(String pkg) {
        return """
                package %s.config;

                import org.springframework.context.annotation.Configuration;
                import org.springframework.scheduling.annotation.EnableScheduling;

                @Configuration
                @EnableScheduling
                public class SchedulingConfig {
                }
                """.formatted(pkg);
    }

    public static String emitAsyncConfig(String pkg) {
        return """
                package %s.config;

                import org.springframework.context.annotation.Configuration;
                import org.springframework.scheduling.annotation.EnableAsync;

                @Configuration
                @EnableAsync
                public class AsyncConfig {
                }
                """.formatted(pkg);
    }

    public static String emitCustomRequestDto(String pkg, String className, List<ServiceOperationSpecDto.CustomDtoFieldDto> fields) {
        Set<String> imports = new TreeSet<>();
        imports.add("lombok.AllArgsConstructor");
        imports.add("lombok.Builder");
        imports.add("lombok.Data");
        imports.add("lombok.NoArgsConstructor");
        boolean hasValidation = false;

        StringBuilder body = new StringBuilder();
        for (ServiceOperationSpecDto.CustomDtoFieldDto f : fields) {
            if (f == null || f.getName() == null || f.getName().isBlank()) continue;
            String javaType = normalizeSimpleType(f.getType());
            addJdkImport(imports, javaType);
            if (f.isRequired()) {
                hasValidation = true;
                if ("String".equals(javaType)) {
                    body.append("    @NotBlank(message = \"").append(f.getName()).append(" is required\")\n");
                } else {
                    body.append("    @NotNull(message = \"").append(f.getName()).append(" is required\")\n");
                }
            }
            body.append("    private ").append(javaType).append(" ").append(sanitizeIdentifier(f.getName())).append(";\n\n");
        }
        if (hasValidation) {
            imports.add("jakarta.validation.constraints.NotBlank");
            imports.add("jakarta.validation.constraints.NotNull");
        }

        StringBuilder impStr = new StringBuilder();
        for (String i : imports) impStr.append("import ").append(i).append(";\n");

        return """
                package %s.dto;

                %s
                @Data
                @Builder
                @NoArgsConstructor
                @AllArgsConstructor
                public class %s {

                %s}
                """.formatted(pkg, impStr.toString(), className, body.toString());
    }

    public static Map<String, String> emitBackgroundJobSupport(String pkg, String packagePath) {
        Map<String, String> files = new LinkedHashMap<>();

        files.put(packagePath + "service/jobs/WorkflowJob.java", """
                package %s.service.jobs;

                import jakarta.persistence.*;
                import java.time.LocalDateTime;

                @Entity
                @Table(name = "workflow_jobs")
                public class WorkflowJob {

                    public enum Status { PENDING, RUNNING, COMPLETED, FAILED }

                    @Id
                    @GeneratedValue(strategy = GenerationType.IDENTITY)
                    private Long id;

                    @Column(name = "workflow_name", nullable = false, length = 255)
                    private String workflowName;

                    @Enumerated(EnumType.STRING)
                    @Column(name = "status", nullable = false, length = 32)
                    private Status status = Status.PENDING;

                    @Column(name = "created_at", nullable = false)
                    private LocalDateTime createdAt = LocalDateTime.now();

                    @Column(name = "started_at")
                    private LocalDateTime startedAt;

                    @Column(name = "completed_at")
                    private LocalDateTime completedAt;

                    @Column(name = "next_retry_at")
                    private LocalDateTime nextRetryAt;

                    @Column(name = "attempt_count")
                    private Integer attemptCount = 0;

                    @Column(name = "max_retries")
                    private Integer maxRetries = 3;

                    @Column(name = "error_message", length = 4000)
                    private String errorMessage;

                    @Column(name = "input_json", length = 65535)
                    private String inputJson;

                    @Column(name = "result_json", length = 65535)
                    private String resultJson;

                    public Long getId() { return id; }
                    public void setId(Long id) { this.id = id; }
                    public String getWorkflowName() { return workflowName; }
                    public void setWorkflowName(String workflowName) { this.workflowName = workflowName; }
                    public Status getStatus() { return status; }
                    public void setStatus(Status status) { this.status = status; }
                    public LocalDateTime getCreatedAt() { return createdAt; }
                    public void setCreatedAt(LocalDateTime createdAt) { this.createdAt = createdAt; }
                    public LocalDateTime getStartedAt() { return startedAt; }
                    public void setStartedAt(LocalDateTime startedAt) { this.startedAt = startedAt; }
                    public LocalDateTime getCompletedAt() { return completedAt; }
                    public void setCompletedAt(LocalDateTime completedAt) { this.completedAt = completedAt; }
                    public LocalDateTime getNextRetryAt() { return nextRetryAt; }
                    public void setNextRetryAt(LocalDateTime nextRetryAt) { this.nextRetryAt = nextRetryAt; }
                    public Integer getAttemptCount() { return attemptCount; }
                    public void setAttemptCount(Integer attemptCount) { this.attemptCount = attemptCount; }
                    public Integer getMaxRetries() { return maxRetries; }
                    public void setMaxRetries(Integer maxRetries) { this.maxRetries = maxRetries; }
                    public String getErrorMessage() { return errorMessage; }
                    public void setErrorMessage(String errorMessage) { this.errorMessage = errorMessage; }
                    public String getInputJson() { return inputJson; }
                    public void setInputJson(String inputJson) { this.inputJson = inputJson; }
                    public String getResultJson() { return resultJson; }
                    public void setResultJson(String resultJson) { this.resultJson = resultJson; }
                }
                """.formatted(pkg));

        files.put(packagePath + "service/jobs/WorkflowJobRepository.java", """
                package %s.service.jobs;

                import org.springframework.data.jpa.repository.JpaRepository;
                import org.springframework.stereotype.Repository;

                import java.time.LocalDateTime;
                import java.util.List;

                @Repository
                public interface WorkflowJobRepository extends JpaRepository<WorkflowJob, Long> {
                    List<WorkflowJob> findByStatusAndNextRetryAtBefore(WorkflowJob.Status status, LocalDateTime cutoff);
                    List<WorkflowJob> findByStatus(WorkflowJob.Status status);
                    List<WorkflowJob> findTop50ByOrderByCreatedAtDesc();
                }
                """.formatted(pkg));

        files.put(packagePath + "service/jobs/WorkflowJobService.java", """
                package %s.service.jobs;

                import com.fasterxml.jackson.databind.ObjectMapper;
                import jakarta.annotation.PostConstruct;
                import org.slf4j.Logger;
                import org.slf4j.LoggerFactory;
                import org.springframework.scheduling.annotation.Scheduled;
                import org.springframework.stereotype.Service;

                import java.time.LocalDateTime;
                import java.util.List;
                import java.util.Map;
                import java.util.concurrent.ConcurrentHashMap;
                import java.util.function.Function;

                /**
                 * Persistent background job queue with non-blocking scheduled retry backoff and startup recovery.
                 */
                @Service
                public class WorkflowJobService {

                    private static final Logger log = LoggerFactory.getLogger(WorkflowJobService.class);

                    private final WorkflowJobRepository repository;
                    private final ObjectMapper objectMapper;
                    private final Map<String, Function<String, Object>> handlers = new ConcurrentHashMap<>();
                    private final Map<String, Integer> retryLimits = new ConcurrentHashMap<>();

                    public WorkflowJobService(WorkflowJobRepository repository, ObjectMapper objectMapper) {
                        this.repository = repository;
                        this.objectMapper = objectMapper;
                    }

                    public void register(String jobKey, Function<String, Object> handler, int maxRetries) {
                        handlers.put(jobKey, handler);
                        retryLimits.put(jobKey, Math.max(0, Math.min(10, maxRetries)));
                    }

                    @PostConstruct
                    public void recoverStuckJobs() {
                        List<WorkflowJob> stuck = repository.findByStatus(WorkflowJob.Status.RUNNING);
                        for (WorkflowJob job : stuck) {
                            job.setStatus(WorkflowJob.Status.PENDING);
                            job.setNextRetryAt(LocalDateTime.now());
                            repository.save(job);
                        }
                    }

                    public WorkflowJob enqueue(String jobKey, Object payload) {
                        WorkflowJob job = new WorkflowJob();
                        job.setWorkflowName(jobKey);
                        job.setStatus(WorkflowJob.Status.PENDING);
                        job.setCreatedAt(LocalDateTime.now());
                        job.setNextRetryAt(LocalDateTime.now());
                        job.setAttemptCount(0);
                        job.setMaxRetries(retryLimits.getOrDefault(jobKey, 3));
                        try {
                            job.setInputJson(payload != null ? objectMapper.writeValueAsString(payload) : "{}");
                        } catch (Exception ex) {
                            job.setInputJson("{}");
                        }
                        return repository.save(job);
                    }

                    @Scheduled(fixedDelay = 2000)
                    public void pollPendingJobs() {
                        List<WorkflowJob> due = repository.findByStatusAndNextRetryAtBefore(
                                WorkflowJob.Status.PENDING, LocalDateTime.now());
                        for (WorkflowJob job : due) {
                            execute(job);
                        }
                    }

                    private void execute(WorkflowJob job) {
                        Function<String, Object> handler = handlers.get(job.getWorkflowName());
                        if (handler == null) return;
                        int attempts = (job.getAttemptCount() != null ? job.getAttemptCount() : 0) + 1;
                        job.setAttemptCount(attempts);
                        job.setStatus(WorkflowJob.Status.RUNNING);
                        job.setStartedAt(LocalDateTime.now());
                        repository.save(job);

                        try {
                            Object result = handler.apply(job.getInputJson());
                            job.setStatus(WorkflowJob.Status.COMPLETED);
                            job.setCompletedAt(LocalDateTime.now());
                            job.setErrorMessage(null);
                            if (result != null) {
                                job.setResultJson(objectMapper.writeValueAsString(result));
                            }
                            repository.save(job);
                        } catch (Exception ex) {
                            int max = job.getMaxRetries() != null ? job.getMaxRetries() : 3;
                            String err = ex.getMessage() != null ? ex.getMessage() : ex.getClass().getSimpleName();
                            job.setErrorMessage(err.length() > 3900 ? err.substring(0, 3900) : err);
                            if (attempts <= max) {
                                long delaySeconds = Math.min(300L, (long) Math.pow(2, attempts));
                                job.setStatus(WorkflowJob.Status.PENDING);
                                job.setNextRetryAt(LocalDateTime.now().plusSeconds(delaySeconds));
                            } else {
                                job.setStatus(WorkflowJob.Status.FAILED);
                                job.setCompletedAt(LocalDateTime.now());
                            }
                            repository.save(job);
                            log.warn("Background job {} (attempt {}/{}) failed: {}", job.getId(), attempts, max, err);
                        }
                    }

                    public List<WorkflowJob> listRecent() {
                        return repository.findTop50ByOrderByCreatedAtDesc();
                    }

                    public WorkflowJob getById(Long id) {
                        return repository.findById(id).orElse(null);
                    }
                }
                """.formatted(pkg));

        files.put(packagePath + "service/jobs/WorkflowJobController.java", """
                package %s.service.jobs;

                import org.springframework.http.ResponseEntity;
                import org.springframework.web.bind.annotation.*;

                import java.util.List;

                @RestController
                @RequestMapping("/api/workflow-jobs")
                @CrossOrigin(origins = "*")
                public class WorkflowJobController {

                    private final WorkflowJobService jobService;

                    public WorkflowJobController(WorkflowJobService jobService) {
                        this.jobService = jobService;
                    }

                    @GetMapping
                    public ResponseEntity<List<WorkflowJob>> listJobs() {
                        return ResponseEntity.ok(jobService.listRecent());
                    }

                    @GetMapping("/{id}")
                    public ResponseEntity<WorkflowJob> getJob(@PathVariable Long id) {
                        WorkflowJob job = jobService.getById(id);
                        return job != null ? ResponseEntity.ok(job) : ResponseEntity.notFound().build();
                    }
                }
                """.formatted(pkg));

        return files;
    }

    // ───────────────────────── Shared Helpers ─────────────────────────

    static String sanitizePath(String raw) {
        if (raw == null) return "";
        String cleaned = raw.trim().replace("\"", "").replace("\\", "");
        if (cleaned.isEmpty()) return "";
        return cleaned.startsWith("/") ? cleaned : "/" + cleaned;
    }

    static String sanitizeClassName(String raw, String fallback) {
        if (raw == null || raw.isBlank()) return fallback;
        String[] parts = raw.replaceAll("[^A-Za-z0-9]+", " ").trim().split("\\s+");
        StringBuilder sb = new StringBuilder();
        for (String p : parts) {
            if (p.isEmpty()) continue;
            sb.append(Character.toUpperCase(p.charAt(0))).append(p.substring(1));
        }
        String res = sb.toString();
        if (res.isEmpty()) return fallback;
        return Character.isDigit(res.charAt(0)) ? "S" + res : res;
    }

    static String sanitizeMethodName(String primary, String fallbackName) {
        String source = (primary != null && !primary.isBlank()) ? primary : fallbackName;
        if (source == null || source.isBlank()) return "execute";
        String spaced = source.replaceAll("([a-z0-9])([A-Z])", "$1 $2").replaceAll("[^A-Za-z0-9]+", " ").trim();
        if (spaced.isEmpty()) return "execute";
        String[] parts = spaced.split("\\s+");
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < parts.length; i++) {
            String w = parts[i].toLowerCase(Locale.ROOT);
            if (w.isEmpty()) continue;
            sb.append(i == 0 ? w : Character.toUpperCase(w.charAt(0)) + w.substring(1));
        }
        String res = sb.toString();
        if (res.isEmpty()) return "execute";
        return Character.isDigit(res.charAt(0)) ? "op" + res : res;
    }

    static String sanitizeIdentifier(String raw) {
        if (raw == null || raw.isBlank()) return "value";
        String clean = raw.replaceAll("[^A-Za-z0-9_]", "");
        if (clean.isEmpty()) return "value";
        return Character.isDigit(clean.charAt(0)) ? "v" + clean : clean;
    }

    static String normalizeSimpleType(String raw) {
        if (raw == null || raw.isBlank()) return "String";
        return switch (raw.trim()) {
            case "String", "Long", "Integer", "Double", "BigDecimal", "Boolean", "LocalDate", "LocalDateTime", "UUID" -> raw.trim();
            default -> raw.trim();
        };
    }

    static void addJdkImport(Set<String> imports, String type) {
        if (type == null) return;
        if (type.contains("BigDecimal")) imports.add("java.math.BigDecimal");
        if (type.contains("LocalDateTime")) imports.add("java.time.LocalDateTime");
        else if (type.contains("LocalDate")) imports.add("java.time.LocalDate");
        if (type.contains("UUID")) imports.add("java.util.UUID");
        if (type.contains("List<")) imports.add("java.util.List");
        if (type.contains("Map<")) imports.add("java.util.Map");
    }

    static String str(Object o) {
        return o == null ? "" : String.valueOf(o).trim();
    }

    static int intVal(Object o, int def) {
        if (o instanceof Number n) return n.intValue();
        if (o instanceof String s) {
            try { return Integer.parseInt(s.trim()); } catch (NumberFormatException ignored) {}
        }
        return def;
    }

    static boolean boolVal(Object o, boolean def) {
        if (o instanceof Boolean b) return b;
        if (o instanceof String s) {
            if ("true".equalsIgnoreCase(s.trim())) return true;
            if ("false".equalsIgnoreCase(s.trim())) return false;
        }
        return def;
    }

    static String entityPkType(EntityDto entity) {
        if (entity == null || entity.getAttributes() == null) return "Long";
        return entity.getAttributes().stream()
                .filter(a -> a.isPrimaryKey())
                .map(a -> a.getType())
                .findFirst()
                .orElse("Long");
    }
}
