/**
 * Java runtime support classes copied into generated projects (package <base>.workflow.runtime).
 * Expr mirrors src/workflow/expressions.ts so the in-browser simulator predicts the generated behaviour.
 * String.raw keeps Java backslashes verbatim; only ${pkg} is interpolated.
 */
export interface RuntimeNeeds {
  http: boolean;
  mail: boolean;
  web: boolean;
  events: boolean;
  schedule: boolean;
  props: boolean;
  backgroundJobs: boolean;
  stateMachines: boolean;
}

export function RUNTIME_FILES(pkg: string, needs: RuntimeNeeds): Record<string, string> {
  const p = `${pkg}.workflow.runtime`;
  const files: Record<string, string> = {};

  files['WorkflowResult.java'] = String.raw`package ${p};

/** Outcome of a workflow run. {@code result} is the optional response body set by a "Stop" step. */
public record WorkflowResult(boolean success, String message, Object result) {

    public static WorkflowResult ok(String message, Object result) {
        return new WorkflowResult(true, message, result);
    }

    public static WorkflowResult failed(String message) {
        return new WorkflowResult(false, message == null || message.isEmpty() ? "Workflow failed" : message, null);
    }
}
`;

  files['WorkflowStop.java'] = String.raw`package ${p};

/** Thrown by a successful "Stop" step to end the run early. Not an error: the transaction commits. */
public class WorkflowStop extends RuntimeException {

    private final transient Object result;

    public WorkflowStop(String message, Object result) {
        super(message, null, false, false);
        this.result = result;
    }

    public Object getResult() {
        return result;
    }
}
`;

  files['WorkflowFailedException.java'] = String.raw`package ${p};

/** Thrown by an error "Stop" step. Rolls back the workflow's database changes. */
public class WorkflowFailedException extends RuntimeException {

    public WorkflowFailedException(String message) {
        super(message == null || message.isEmpty() ? "Workflow stopped with an error" : message);
    }
}
`;

  files['Expr.java'] = String.raw`package ${p};

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.SerializationFeature;
import com.fasterxml.jackson.core.JsonGenerator;
import org.springframework.beans.BeanWrapperImpl;

import java.math.BigDecimal;
import java.math.MathContext;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Template evaluation used by generated workflows.
 * <ul>
 *   <li>{@code "{{path}}"} alone returns the raw value (type preserved)</li>
 *   <li>{@code "Hi {{user.name}}"} interpolates text</li>
 *   <li>Built-ins: {@code now}, {@code today}, {@code now-30d}, {@code now+2h}, {@code now-15m}</li>
 * </ul>
 */
public final class Expr {

    private static final Pattern SINGLE = Pattern.compile("^\\s*\\{\\{\\s*([^{}]+?)\\s*\\}\\}\\s*$");
    private static final Pattern ANY = Pattern.compile("\\{\\{\\s*([^{}]+?)\\s*\\}\\}");
    private static final Pattern NOW = Pattern.compile("^now(?:([+-])(\\d+)([dhm]))?$");
    private static final Pattern NUMBER = Pattern.compile("^-?\\d+(\\.\\d+)?$");
    private static final Pattern DATE = Pattern.compile("^\\d{4}-\\d{2}-\\d{2}(T\\d{2}:\\d{2}(:\\d{2}(\\.\\d+)?)?)?.*");
    private static final DateTimeFormatter ISO = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss");
    private static final MathContext PRECISION = new MathContext(15);
    private static final ObjectMapper JSON = new ObjectMapper()
            .findAndRegisterModules()
            .disable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS)
            .disable(SerializationFeature.FAIL_ON_EMPTY_BEANS)
            .enable(JsonGenerator.Feature.WRITE_BIGDECIMAL_AS_PLAIN);

    private Expr() {
    }

    public static Object eval(String template, Map<String, Object> ctx) {
        if (template == null) {
            return null;
        }
        Matcher single = SINGLE.matcher(template);
        if (single.matches()) {
            return resolve(single.group(1), ctx);
        }
        if (!template.contains("{{")) {
            return template;
        }
        Matcher m = ANY.matcher(template);
        StringBuilder sb = new StringBuilder();
        while (m.find()) {
            m.appendReplacement(sb, Matcher.quoteReplacement(str(resolve(m.group(1), ctx))));
        }
        m.appendTail(sb);
        return sb.toString();
    }

    /** Fills a JSON template: every placeholder becomes a JSON value (text is quoted and escaped). */
    public static String evalJson(String template, Map<String, Object> ctx) {
        if (template == null) {
            return null;
        }
        Matcher m = ANY.matcher(template);
        StringBuilder sb = new StringBuilder();
        while (m.find()) {
            m.appendReplacement(sb, Matcher.quoteReplacement(toJson(resolve(m.group(1), ctx))));
        }
        m.appendTail(sb);
        return sb.toString();
    }

    public static Object resolve(String path, Map<String, Object> ctx) {
        String[] segs = path.trim().split("\\.");
        String head = segs[0].trim();
        Object cur;
        Matcher now = NOW.matcher(head);
        if (now.matches()) {
            LocalDateTime t = LocalDateTime.now().truncatedTo(ChronoUnit.SECONDS);
            if (now.group(1) != null) {
                long amount = Long.parseLong(now.group(2)) * ("-".equals(now.group(1)) ? -1 : 1);
                ChronoUnit unit = switch (now.group(3)) {
                    case "d" -> ChronoUnit.DAYS;
                    case "h" -> ChronoUnit.HOURS;
                    default -> ChronoUnit.MINUTES;
                };
                t = t.plus(amount, unit);
            }
            cur = t;
        } else if ("today".equals(head)) {
            cur = LocalDate.now();
        } else {
            cur = ctx.get(head);
        }
        for (int i = 1; i < segs.length; i++) {
            cur = step(cur, segs[i].trim());
        }
        return cur;
    }

    private static Object step(Object cur, String seg) {
        if (cur == null) {
            return null;
        }
        if (cur instanceof Map<?, ?> map) {
            return map.get(seg);
        }
        if (cur instanceof List<?> list) {
            if ("size".equals(seg) || "length".equals(seg)) {
                return list.size();
            }
            if (seg.matches("\\d+")) {
                int idx = Integer.parseInt(seg);
                return idx < list.size() ? list.get(idx) : null;
            }
            return null;
        }
        if (cur instanceof Collection<?> c && ("size".equals(seg) || "length".equals(seg))) {
            return c.size();
        }
        if (cur instanceof String || cur instanceof Number || cur instanceof Boolean || cur instanceof Enum<?>) {
            return null;
        }
        BeanWrapperImpl bean = new BeanWrapperImpl(cur);
        return bean.isReadableProperty(seg) ? bean.getPropertyValue(seg) : null;
    }

    public static String str(Object v) {
        if (v == null) {
            return "";
        }
        if (v instanceof String s) {
            return s;
        }
        if (v instanceof BigDecimal d) {
            return plain(d).toPlainString();
        }
        if (v instanceof Double || v instanceof Float) {
            return plain(new BigDecimal(v.toString())).toPlainString();
        }
        if (v instanceof Number || v instanceof Boolean || v instanceof LocalDate) {
            return v.toString();
        }
        if (v instanceof LocalDateTime t) {
            return t.format(ISO);
        }
        if (v instanceof Enum<?> e) {
            return e.name();
        }
        return toJson(v);
    }

    private static String toJson(Object v) {
        try {
            return JSON.writeValueAsString(v);
        } catch (Exception e) {
            return JSON.valueToTree(String.valueOf(v)).toString();
        }
    }

    public static BigDecimal num(Object v) {
        if (v instanceof BigDecimal d) {
            return d;
        }
        if (v instanceof Number n) {
            return new BigDecimal(n.toString());
        }
        if (v instanceof String s && NUMBER.matcher(s.trim()).matches()) {
            return new BigDecimal(s.trim());
        }
        return null;
    }

    private static LocalDateTime date(Object v) {
        if (v instanceof LocalDateTime t) {
            return t;
        }
        if (v instanceof LocalDate d) {
            return d.atStartOfDay();
        }
        if (v instanceof String s && DATE.matcher(s).matches()) {
            try {
                if (s.length() == 10) {
                    return LocalDate.parse(s).atStartOfDay();
                }
                try {
                    return LocalDateTime.parse(s);
                } catch (DateTimeParseException e) {
                    return OffsetDateTime.parse(s).toLocalDateTime();
                }
            } catch (DateTimeParseException e) {
                return null;
            }
        }
        return null;
    }

    private static int cmp(Object a, Object b) {
        BigDecimal na = num(a);
        BigDecimal nb = num(b);
        if (na != null && nb != null) {
            return Integer.signum(na.compareTo(nb));
        }
        LocalDateTime da = date(a);
        LocalDateTime db = date(b);
        if (da != null && db != null) {
            return Integer.signum(da.compareTo(db));
        }
        return Integer.signum(str(a).compareTo(str(b)));
    }

    private static boolean isEmpty(Object v) {
        return v == null || "".equals(v) || (v instanceof Collection<?> c && c.isEmpty());
    }

    public static boolean compare(Object left, String op, Object right) {
        return switch (op) {
            case "isNull" -> isEmpty(left);
            case "isNotNull" -> !isEmpty(left);
            case "contains" -> left instanceof Collection<?> c
                    ? c.stream().anyMatch(x -> cmp(x, right) == 0)
                    : left != null && str(left).contains(str(right));
            case "eq" -> (left == null && (right == null || "".equals(right))) || (left != null && cmp(left, right) == 0);
            case "neq" -> !compare(left, "eq", right);
            case "gt" -> left != null && cmp(left, right) > 0;
            case "gte" -> left != null && cmp(left, right) >= 0;
            case "lt" -> left != null && cmp(left, right) < 0;
            case "lte" -> left != null && cmp(left, right) <= 0;
            default -> false;
        };
    }

    public static BigDecimal math(Object left, String op, Object right) {
        BigDecimal a = num(left);
        BigDecimal b = num(right);
        if (a == null || b == null) {
            throw new IllegalArgumentException("Cannot calculate " + str(left) + " " + op + " " + str(right)
                    + ": both values must be numbers");
        }
        if (("/".equals(op) || "%".equals(op)) && b.signum() == 0) {
            throw new ArithmeticException("Division by zero");
        }
        BigDecimal r = switch (op) {
            case "+" -> a.add(b);
            case "-" -> a.subtract(b);
            case "*" -> a.multiply(b);
            case "/" -> a.divide(b, MathContext.DECIMAL64);
            case "%" -> a.remainder(b);
            default -> throw new IllegalArgumentException("Unknown operation " + op);
        };
        return plain(r.round(PRECISION));
    }

    public static Number aggregate(Object source, String op, String field) {
        List<Object> items = list(source);
        if ("count".equals(op)) {
            return items.size();
        }
        List<BigDecimal> values = new ArrayList<>();
        for (Object item : items) {
            Object v = item;
            if (field != null && !field.isEmpty()) {
                v = item == null ? null : resolveOn(item, field);
            }
            BigDecimal n = num(v);
            if (n != null) {
                values.add(n);
            }
        }
        if ("sum".equals(op)) {
            return plain(values.stream().reduce(BigDecimal.ZERO, BigDecimal::add));
        }
        if (values.isEmpty()) {
            return null;
        }
        return switch (op) {
            case "avg" -> plain(values.stream().reduce(BigDecimal.ZERO, BigDecimal::add)
                    .divide(BigDecimal.valueOf(values.size()), MathContext.DECIMAL64).round(PRECISION));
            case "min" -> plain(values.stream().min(BigDecimal::compareTo).orElseThrow());
            case "max" -> plain(values.stream().max(BigDecimal::compareTo).orElseThrow());
            default -> throw new IllegalArgumentException("Unknown operation " + op);
        };
    }

    private static Object resolveOn(Object item, String path) {
        Object cur = item;
        for (String seg : path.split("\\.")) {
            cur = step(cur, seg.trim());
        }
        return cur;
    }

    public static List<Object> list(Object v) {
        if (v instanceof Collection<?> c) {
            return new ArrayList<>(c);
        }
        throw new IllegalArgumentException("Expected a list but got " + (v == null ? "nothing" : Objects.toString(str(v))));
    }

    private static BigDecimal plain(BigDecimal d) {
        BigDecimal s = d.stripTrailingZeros();
        return s.scale() < 0 ? s.setScale(0) : s;
    }
}
`;

  files['Conv.java'] = String.raw`package ${p};

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.format.DateTimeParseException;
import java.util.UUID;

/** Converts workflow values into entity field types. Throws IllegalArgumentException with a readable message. */
public final class Conv {

    private Conv() {
    }

    @SuppressWarnings({"unchecked", "rawtypes"})
    public static <T> T to(Object v, Class<T> type) {
        if (v == null) {
            return null;
        }
        if ("".equals(v) && type != String.class) {
            return null;
        }
        if (type.isInstance(v)) {
            return (T) v;
        }
        try {
            if (type == String.class) {
                return (T) Expr.str(v);
            }
            if (type == Integer.class || type == int.class) {
                return (T) Integer.valueOf(number(v).intValueExact());
            }
            if (type == Long.class || type == long.class) {
                return (T) Long.valueOf(number(v).longValueExact());
            }
            if (type == BigDecimal.class) {
                return (T) number(v);
            }
            if (type == Double.class || type == double.class) {
                return (T) Double.valueOf(number(v).doubleValue());
            }
            if (type == Boolean.class || type == boolean.class) {
                String s = Expr.str(v);
                if ("true".equals(s) || "false".equals(s)) {
                    return (T) Boolean.valueOf(s);
                }
                throw new IllegalArgumentException("\"" + s + "\" is not true/false");
            }
            if (type == UUID.class) {
                return (T) UUID.fromString(Expr.str(v));
            }
            if (type == LocalDate.class) {
                if (v instanceof LocalDateTime t) {
                    return (T) t.toLocalDate();
                }
                String s = Expr.str(v);
                return (T) LocalDate.parse(s.length() > 10 ? s.substring(0, 10) : s);
            }
            if (type == LocalDateTime.class) {
                if (v instanceof LocalDate d) {
                    return (T) d.atStartOfDay();
                }
                String s = Expr.str(v);
                if (s.length() == 10) {
                    return (T) LocalDate.parse(s).atStartOfDay();
                }
                try {
                    return (T) LocalDateTime.parse(s);
                } catch (DateTimeParseException e) {
                    return (T) OffsetDateTime.parse(s).toLocalDateTime();
                }
            }
            if (type.isEnum()) {
                return (T) Enum.valueOf((Class) type, Expr.str(v));
            }
        } catch (ArithmeticException | DateTimeParseException | IllegalArgumentException e) {
            if (e instanceof IllegalArgumentException && e.getMessage() != null && e.getMessage().endsWith("is not true/false")) {
                throw e;
            }
            throw new IllegalArgumentException("Cannot use \"" + Expr.str(v) + "\" as " + type.getSimpleName(), e);
        }
        throw new IllegalArgumentException("Unsupported field type " + type.getName());
    }

    private static BigDecimal number(Object v) {
        BigDecimal n = Expr.num(v);
        if (n == null) {
            throw new IllegalArgumentException("\"" + Expr.str(v) + "\" is not a number");
        }
        return n;
    }
}
`;

  if (needs.stateMachines) {
    files['StateMachineTransition.java'] = String.raw`package ${p};

import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * State machine transition validator. Checks if a transition from one state to another is allowed.
 * @param <E> Enum type representing states
 */
public final class StateMachineTransition<E extends Enum<E>> {

    public record Transition<T>(T from, T to) {}

    private final Class<E> stateType;
    private final Map<E, Set<E>> allowed;

    public StateMachineTransition(Class<E> stateType, List<Transition<E>> transitions) {
        this.stateType = stateType;
        this.allowed = new HashMap<>();
        for (Transition<E> t : transitions) {
            allowed.computeIfAbsent(t.from(), k -> new HashSet<>()).add(t.to());
        }
    }

    public Class<E> stateType() {
        return stateType;
    }

    public boolean canTransition(E from, E to) {
        if (from == null || to == null) {
            return false;
        }
        if (from.equals(to)) {
            return true;
        }
        Set<E> nexts = allowed.get(from);
        return nexts != null && nexts.contains(to);
    }

    public Set<E> allowedNextStates(E from) {
        return allowed.getOrDefault(from, Set.of());
    }
}
`;
  }

  files['Q.java'] = String.raw`package ${p};

import jakarta.persistence.EntityManager;
import jakarta.persistence.TypedQuery;
import jakarta.persistence.criteria.CriteriaBuilder;
import jakarta.persistence.criteria.CriteriaQuery;
import jakarta.persistence.criteria.Expression;
import jakarta.persistence.criteria.Path;
import jakarta.persistence.criteria.Predicate;
import jakarta.persistence.criteria.Root;
import org.springframework.beans.BeanWrapperImpl;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/** Database helpers for "Find / Update / Delete record" steps (JPA Criteria, no repository changes needed). */
public final class Q {

    public record Filter(String field, String op, Object value) {
    }

    private Q() {
    }

    public static Filter f(String field, String op, Object value) {
        return new Filter(field, op, value);
    }

    public static <T> List<T> list(EntityManager em, Class<T> type, List<Filter> filters, String sort, boolean desc,
                                   Integer limit) {
        CriteriaBuilder cb = em.getCriteriaBuilder();
        CriteriaQuery<T> cq = cb.createQuery(type);
        Root<T> root = cq.from(type);
        List<Predicate> where = new ArrayList<>();
        for (Filter f : filters) {
            where.add(predicate(cb, root.get(f.field()), f));
        }
        cq.select(root).where(where.toArray(new Predicate[0]));
        if (sort != null && !sort.isEmpty()) {
            cq.orderBy(desc ? cb.desc(root.get(sort)) : cb.asc(root.get(sort)));
        }
        TypedQuery<T> q = em.createQuery(cq);
        if (limit != null) {
            q.setMaxResults(limit);
        }
        return q.getResultList();
    }

    public static <T> T first(EntityManager em, Class<T> type, List<Filter> filters, String sort, boolean desc) {
        List<T> found = list(em, type, filters, sort, desc, 1);
        return found.isEmpty() ? null : found.get(0);
    }

    public static <T> T byId(EntityManager em, Class<T> type, Class<?> idType, Object id) {
        Object key = Conv.to(id, idType);
        return key == null ? null : em.find(type, key);
    }

    /** Like {@link #byId}, but returns {@code null} when a soft-deleted entity has a non-null {@code deletedAt}. */
    public static <T> T byIdActive(EntityManager em, Class<T> type, Class<?> idType, Object id) {
        T found = byId(em, type, idType, id);
        if (found == null) {
            return null;
        }
        BeanWrapperImpl bean = new BeanWrapperImpl(found);
        if (bean.isReadableProperty("deletedAt") && bean.getPropertyValue("deletedAt") != null) {
            return null;
        }
        return found;
    }

    /** Returns the managed entity for a record value, reloading it by id in the current transaction. */
    public static <T> T managed(EntityManager em, Class<T> type, Object record) {
        if (record == null) {
            throw new IllegalArgumentException("The " + type.getSimpleName() + " record is empty");
        }
        if (!type.isInstance(record)) {
            throw new IllegalArgumentException("Expected a " + type.getSimpleName() + " record but got "
                    + (record instanceof Map ? "an object" : Expr.str(record)));
        }
        if (em.contains(record)) {
            return type.cast(record);
        }
        Object id = em.getEntityManagerFactory().getPersistenceUnitUtil().getIdentifier(record);
        T found = id == null ? null : em.find(type, id);
        if (found == null) {
            throw new IllegalStateException(type.getSimpleName() + " " + id + " no longer exists");
        }
        return found;
    }

    /** Like {@link #managed}, but returns {@code null} when {@code record} is null or empty (for optional relations). */
    public static <T> T managedOrNull(EntityManager em, Class<T> type, Object record) {
        if (record == null || "".equals(record)) {
            return null;
        }
        return managed(em, type, record);
    }

    /**
     * Resolves a relation target from either an entity instance or its primary key value.
     * Returns {@code null} when blank so optional {@code @ManyToOne} / {@code @OneToOne} links can be cleared.
     */
    public static <T> T managedOrNull(EntityManager em, Class<T> type, Class<?> idType, Object recordOrId) {
        if (recordOrId == null || "".equals(recordOrId)) {
            return null;
        }
        if (type.isInstance(recordOrId)) {
            return managed(em, type, recordOrId);
        }
        Object key = Conv.to(recordOrId, idType);
        if (key == null) {
            return null;
        }
        T found = em.find(type, key);
        if (found == null) {
            throw new IllegalStateException(type.getSimpleName() + " " + key + " no longer exists");
        }
        return found;
    }

    @SuppressWarnings({"unchecked", "rawtypes"})
    private static Predicate predicate(CriteriaBuilder cb, Path<Object> path, Filter f) {
        Class<?> javaType = path.getJavaType();
        boolean text = javaType == String.class;
        switch (f.op()) {
            case "isNull":
                return text ? cb.or(cb.isNull(path), cb.equal(path, "")) : cb.isNull(path);
            case "isNotNull":
                return text ? cb.and(cb.isNotNull(path), cb.notEqual(path, "")) : cb.isNotNull(path);
            case "contains": {
                String needle = Expr.str(f.value()).replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_");
                return cb.like(path.as(String.class), "%" + needle + "%", '\\');
            }
            default:
                break;
        }
        Object v = Conv.to(f.value(), javaType);
        Expression<Comparable> c = (Expression) path;
        return switch (f.op()) {
            case "eq" -> v == null ? cb.isNull(path) : cb.equal(path, v);
            case "neq" -> v == null ? cb.isNotNull(path) : cb.or(cb.isNull(path), cb.notEqual(path, v));
            case "gt" -> v == null ? cb.disjunction() : cb.greaterThan(c, (Comparable) v);
            case "gte" -> v == null ? cb.disjunction() : cb.greaterThanOrEqualTo(c, (Comparable) v);
            case "lt" -> v == null ? cb.disjunction() : cb.lessThan(c, (Comparable) v);
            case "lte" -> v == null ? cb.disjunction() : cb.lessThanOrEqualTo(c, (Comparable) v);
            default -> throw new IllegalArgumentException("Unknown filter " + f.op());
        };
    }
}
`;

  if (needs.web) {
    files['WorkflowResponses.java'] = String.raw`package ${p};

import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.function.Supplier;

/** Maps workflow outcomes to HTTP responses for API and webhook triggers. */
public final class WorkflowResponses {

    private WorkflowResponses() {
    }

    public static Map<String, Object> input(Object body) {
        Map<String, Object> vars = new HashMap<>();
        vars.put("input", body == null ? new LinkedHashMap<String, Object>() : body);
        return vars;
    }

    public static ResponseEntity<Map<String, Object>> call(Supplier<WorkflowResult> run) {
        try {
            WorkflowResult r = run.get();
            return ResponseEntity.ok(body(true, r.message(), r.result()));
        } catch (WorkflowFailedException e) {
            return ResponseEntity.badRequest().body(body(false, e.getMessage(), null));
        } catch (IllegalArgumentException | IllegalStateException | ArithmeticException e) {
            return ResponseEntity.unprocessableEntity().body(body(false, e.getMessage(), null));
        }
    }

    public static boolean secretMatches(String expected, String provided) {
        if (expected == null || expected.isEmpty() || provided == null) {
            return false;
        }
        return MessageDigest.isEqual(expected.getBytes(StandardCharsets.UTF_8), provided.getBytes(StandardCharsets.UTF_8));
    }

    public static ResponseEntity<Map<String, Object>> accepted(Long jobId) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("success", true);
        m.put("jobId", jobId);
        m.put("status", "PENDING");
        m.put("message", "Workflow queued for background execution");
        return ResponseEntity.status(HttpStatus.ACCEPTED).body(m);
    }

    public static ResponseEntity<Map<String, Object>> unauthorized() {
        return ResponseEntity.status(HttpStatus.UNAUTHORIZED).body(body(false, "Invalid or missing X-Webhook-Secret", null));
    }

    private static Map<String, Object> body(boolean success, String message, Object result) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("success", success);
        m.put("message", message);
        m.put("result", result);
        return m;
    }
}
`;
  }

  if (needs.http) {
    files['WorkflowHttp.java'] = String.raw`package ${p};

import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.Map;

/** Executes "HTTP request" steps. Returns {status, body[, error]}; status 0 means the call did not complete. */
@Component
public class WorkflowHttp {

    private final HttpClient client;
    private final Duration readTimeout;
    private final ObjectMapper json = new ObjectMapper();

    public WorkflowHttp(WorkflowProperties properties) {
        int connectSec = Math.max(1, properties.getHttp().getConnectTimeoutSeconds());
        int readSec = Math.max(1, properties.getHttp().getReadTimeoutSeconds());
        this.client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(connectSec)).build();
        this.readTimeout = Duration.ofSeconds(readSec);
    }

    public Map<String, Object> send(String method, String url, Map<String, String> headers, String body) {
        HttpRequest.Builder req = HttpRequest.newBuilder(URI.create(url)).timeout(readTimeout);
        headers.forEach(req::header);
        if (body != null && headers.keySet().stream().noneMatch("content-type"::equalsIgnoreCase)) {
            req.header("Content-Type", "application/json");
        }
        req.method(method, body == null ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofString(body));
        Map<String, Object> out = new LinkedHashMap<>();
        try {
            HttpResponse<String> res = client.send(req.build(), HttpResponse.BodyHandlers.ofString());
            out.put("status", res.statusCode());
            out.put("body", parse(res.body()));
        } catch (IOException e) {
            out.put("status", 0);
            out.put("body", null);
            out.put("error", e.getMessage());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            out.put("status", 0);
            out.put("body", null);
            out.put("error", "Interrupted");
        }
        return out;
    }

    public static boolean isOk(Map<String, Object> response) {
        Object s = response.get("status");
        return s instanceof Integer code && code >= 200 && code < 300;
    }

    private Object parse(String text) {
        if (text == null || text.isBlank()) {
            return null;
        }
        try {
            return json.readValue(text, Object.class);
        } catch (IOException e) {
            return text;
        }
    }
}
`;
  }

  if (needs.mail) {
    files['WorkflowMailer.java'] = String.raw`package ${p};

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mail.SimpleMailMessage;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.stereotype.Component;

/**
 * Sends "Send email" steps.
 * Wires Spring's {@link JavaMailSender} when SMTP ({@code spring.mail.host}) is configured and
 * {@code scaffy.workflows.mail.enabled=true}; otherwise automatically falls back to structured logging.
 */
@Component
public class WorkflowMailer {

    private static final Logger log = LoggerFactory.getLogger(WorkflowMailer.class);

    private final WorkflowProperties properties;
    private final JavaMailSender mailSender;

    public WorkflowMailer(
            WorkflowProperties properties,
            @Autowired(required = false) JavaMailSender mailSender) {
        this.properties = properties;
        this.mailSender = mailSender;
    }

    public void send(String to, String subject, String body) {
        if (to == null || to.isBlank()) {
            throw new IllegalArgumentException("Email recipient is empty");
        }
        if (mailSender != null && properties.getMail().isEnabled()) {
            SimpleMailMessage message = new SimpleMailMessage();
            String from = properties.getMail().getFrom();
            if (from != null && !from.isBlank()) {
                message.setFrom(from);
            }
            message.setTo(to);
            message.setSubject(subject == null ? "" : subject);
            message.setText(body == null ? "" : body);
            mailSender.send(message);
            log.info("[workflow email] sent via SMTP to={} subject={}", to, subject);
            return;
        }
        log.info("[workflow email] (log-only fallback) to={} subject={}\n{}", to, subject, body);
    }
}
`;
  }

  if (needs.events || needs.backgroundJobs) {
    files['WorkflowExecutionContext.java'] = String.raw`package ${p};

import java.util.HashSet;
import java.util.Set;
import java.util.function.Supplier;

/**
 * Thread-scoped guard tracking active workflow names so entity-triggered workflows
 * never recursively re-trigger themselves in either synchronous or async background runs.
 */
public final class WorkflowExecutionContext {

    private static final ThreadLocal<Set<String>> ACTIVE = ThreadLocal.withInitial(HashSet::new);

    private WorkflowExecutionContext() {
    }

    public static boolean isActive(String workflowName) {
        return ACTIVE.get().contains(workflowName);
    }

    public static <T> T runGuarded(String workflowName, Supplier<T> action) {
        Set<String> active = ACTIVE.get();
        if (!active.add(workflowName)) {
            return null;
        }
        try {
            return action.get();
        } finally {
            active.remove(workflowName);
            if (active.isEmpty()) {
                ACTIVE.remove();
            }
        }
    }

    public static void runGuarded(String workflowName, Runnable action) {
        runGuarded(workflowName, () -> {
            action.run();
            return null;
        });
    }
}
`;
  }

  if (needs.events) {
    files['RecordChangedEvent.java'] = String.raw`package ${p};

/** Published when a JPA entity is created, updated or deleted. {@code event} is "created", "updated" or "deleted". */
public record RecordChangedEvent(Object entity, String event) {
}
`;
    files['WorkflowEntityEvents.java'] = String.raw`package ${p};

import jakarta.annotation.PostConstruct;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.engine.spi.SessionFactoryImplementor;
import org.hibernate.event.service.spi.EventListenerRegistry;
import org.hibernate.event.spi.EventType;
import org.hibernate.event.spi.PostDeleteEvent;
import org.hibernate.event.spi.PostDeleteEventListener;
import org.hibernate.event.spi.PostInsertEvent;
import org.hibernate.event.spi.PostInsertEventListener;
import org.hibernate.event.spi.PostUpdateEvent;
import org.hibernate.event.spi.PostUpdateEventListener;
import org.hibernate.persister.entity.EntityPersister;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Component;

/** Bridges Hibernate entity events to Spring {@link RecordChangedEvent}s without touching the entity classes. */
@Component
public class WorkflowEntityEvents implements PostInsertEventListener, PostUpdateEventListener, PostDeleteEventListener {

    private final transient EntityManagerFactory emf;
    private final transient ApplicationEventPublisher publisher;

    public WorkflowEntityEvents(EntityManagerFactory emf, ApplicationEventPublisher publisher) {
        this.emf = emf;
        this.publisher = publisher;
    }

    @PostConstruct
    void register() {
        EventListenerRegistry registry = emf.unwrap(SessionFactoryImplementor.class)
                .getServiceRegistry()
                .getService(EventListenerRegistry.class);
        registry.appendListeners(EventType.POST_INSERT, this);
        registry.appendListeners(EventType.POST_UPDATE, this);
        registry.appendListeners(EventType.POST_DELETE, this);
    }

    @Override
    public void onPostInsert(PostInsertEvent event) {
        publisher.publishEvent(new RecordChangedEvent(event.getEntity(), "created"));
    }

    @Override
    public void onPostUpdate(PostUpdateEvent event) {
        publisher.publishEvent(new RecordChangedEvent(event.getEntity(), "updated"));
    }

    @Override
    public void onPostDelete(PostDeleteEvent event) {
        publisher.publishEvent(new RecordChangedEvent(event.getEntity(), "deleted"));
    }

    public boolean requiresPostCommitHandling(EntityPersister persister) {
        return false;
    }
}
`;
  }

  if (needs.schedule || needs.backgroundJobs) {
    files['WorkflowSchedulingConfig.java'] = String.raw`package ${p};

import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.EnableScheduling;

/** Enables Spring @Scheduled triggers and background-job retry polling. */
@Configuration
@EnableScheduling
public class WorkflowSchedulingConfig {
}
`;
  }

  if (needs.props || needs.http || needs.mail) {
    files['WorkflowProperties.java'] = String.raw`package ${p};

import org.springframework.boot.context.properties.ConfigurationProperties;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Typed configuration properties for generated workflows (prefix {@code scaffy.workflows}).
 * Override any setting via {@code workflows.properties}, {@code application.properties}, or environment variables.
 */
@ConfigurationProperties(prefix = "scaffy.workflows")
public class WorkflowProperties {

    private Map<String, String> webhookSecrets = new LinkedHashMap<>();
    private Http http = new Http();
    private Mail mail = new Mail();

    public Map<String, String> getWebhookSecrets() {
        return webhookSecrets;
    }

    public void setWebhookSecrets(Map<String, String> webhookSecrets) {
        this.webhookSecrets = webhookSecrets;
    }

    public String getWebhookSecret(String workflowKey) {
        return webhookSecrets.getOrDefault(workflowKey, "");
    }

    public Http getHttp() {
        return http;
    }

    public void setHttp(Http http) {
        this.http = http;
    }

    public Mail getMail() {
        return mail;
    }

    public void setMail(Mail mail) {
        this.mail = mail;
    }

    public static class Http {
        private int connectTimeoutSeconds = 10;
        private int readTimeoutSeconds = 30;

        public int getConnectTimeoutSeconds() {
            return connectTimeoutSeconds;
        }

        public void setConnectTimeoutSeconds(int connectTimeoutSeconds) {
            this.connectTimeoutSeconds = connectTimeoutSeconds;
        }

        public int getReadTimeoutSeconds() {
            return readTimeoutSeconds;
        }

        public void setReadTimeoutSeconds(int readTimeoutSeconds) {
            this.readTimeoutSeconds = readTimeoutSeconds;
        }
    }

    public static class Mail {
        private boolean enabled = false;
        private String from = "noreply@example.com";

        public boolean isEnabled() {
            return enabled;
        }

        public void setEnabled(boolean enabled) {
            this.enabled = enabled;
        }

        public String getFrom() {
            return from;
        }

        public void setFrom(String from) {
            this.from = from;
        }
    }
}
`;
    files['WorkflowPropertiesConfig.java'] = String.raw`package ${p};

import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.PropertySource;

/** Registers typed {@link WorkflowProperties} and optionally loads {@code workflows.properties}. */
@Configuration
@EnableConfigurationProperties(WorkflowProperties.class)
@PropertySource(value = "classpath:workflows.properties", ignoreResourceNotFound = true)
public class WorkflowPropertiesConfig {
}
`;
  }

  if (needs.backgroundJobs) {
    files['WorkflowJob.java'] = String.raw`package ${p};

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.LocalDateTime;

/** Tracks background workflow executions, retry scheduling, and crash recovery state. */
@Entity
@Table(name = "workflow_jobs")
public class WorkflowJob {

    public enum Status {
        PENDING, RUNNING, SUCCEEDED, FAILED
    }

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "workflow_name", nullable = false)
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
`;

    files['WorkflowJobRepository.java'] = String.raw`package ${p};

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.time.LocalDateTime;
import java.util.List;

@Repository
public interface WorkflowJobRepository extends JpaRepository<WorkflowJob, Long> {
    List<WorkflowJob> findByWorkflowNameOrderByCreatedAtDesc(String workflowName);
    List<WorkflowJob> findByStatusOrderByCreatedAtDesc(WorkflowJob.Status status);
    List<WorkflowJob> findByStatus(WorkflowJob.Status status);
    List<WorkflowJob> findByStatusAndNextRetryAtLessThanEqual(WorkflowJob.Status status, LocalDateTime now);
}
`;

    files['AsyncConfig.java'] = String.raw`package ${p};

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.TaskScheduler;
import org.springframework.scheduling.annotation.EnableAsync;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;
import org.springframework.scheduling.concurrent.ThreadPoolTaskScheduler;

import java.util.concurrent.Executor;

/** Configures async worker pool and non-blocking retry scheduler for background workflows. */
@Configuration
@EnableAsync
public class AsyncConfig {

    @Bean(name = "workflowExecutor")
    public Executor workflowExecutor() {
        ThreadPoolTaskExecutor executor = new ThreadPoolTaskExecutor();
        executor.setCorePoolSize(2);
        executor.setMaxPoolSize(10);
        executor.setQueueCapacity(100);
        executor.setThreadNamePrefix("workflow-");
        executor.initialize();
        return executor;
    }

    @Bean(name = "workflowTaskScheduler")
    public TaskScheduler workflowTaskScheduler() {
        ThreadPoolTaskScheduler scheduler = new ThreadPoolTaskScheduler();
        scheduler.setPoolSize(2);
        scheduler.setThreadNamePrefix("workflow-retry-");
        scheduler.initialize();
        return scheduler;
    }
}
`;

    files['WorkflowJobService.java'] = String.raw`package ${p};

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.scheduling.TaskScheduler;
import org.springframework.scheduling.annotation.Async;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Instant;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Function;

/**
 * Manages background workflow execution, non-blocking scheduled backoff retries via {@link TaskScheduler},
 * startup recovery of interrupted jobs, and manual re-queuing.
 */
@Service
public class WorkflowJobService {

    private static final Logger log = LoggerFactory.getLogger(WorkflowJobService.class);
    private static final TypeReference<Map<String, Object>> MAP_TYPE = new TypeReference<>() {};

    private record RegisteredWorkflow(Function<Map<String, Object>, WorkflowResult> runner, int defaultMaxRetries) {}
    private record ClaimedJob(String workflowName, int attempt, Map<String, Object> input) {}

    private final WorkflowJobRepository repository;
    private final ObjectMapper objectMapper;
    private final TransactionTemplate requiresNewTx;
    private final TaskScheduler taskScheduler;
    private final Map<String, RegisteredWorkflow> registry = new ConcurrentHashMap<>();
    private final Set<Long> inFlightJobs = ConcurrentHashMap.newKeySet();

    public WorkflowJobService(
            WorkflowJobRepository repository,
            ObjectMapper objectMapper,
            PlatformTransactionManager transactionManager,
            @Qualifier("workflowTaskScheduler") TaskScheduler taskScheduler) {
        this.repository = repository;
        this.objectMapper = objectMapper;
        this.requiresNewTx = new TransactionTemplate(transactionManager);
        this.requiresNewTx.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        this.taskScheduler = taskScheduler;
    }

    /** Registers a workflow runner so retries and crash recovery can execute persisted jobs. */
    public void register(String workflowName, Function<Map<String, Object>, WorkflowResult> runner, int defaultMaxRetries) {
        registry.put(workflowName, new RegisteredWorkflow(runner, Math.max(0, defaultMaxRetries)));
    }

    /** Enqueues a workflow with the default retry budget (3 retries). */
    @Transactional
    public Long enqueue(String workflowName, Map<String, Object> input) {
        return enqueue(workflowName, input, 3);
    }

    /**
     * Enqueues a workflow to run in the background.
     * @param workflowName Name of the workflow class (e.g., "ProcessOrderWorkflow")
     * @param input Input map to pass to the workflow
     * @param maxRetries Number of retries after an initial failure (0-10)
     * @return Job ID
     */
    @Transactional
    public Long enqueue(String workflowName, Map<String, Object> input, int maxRetries) {
        WorkflowJob job = new WorkflowJob();
        job.setWorkflowName(workflowName);
        job.setStatus(WorkflowJob.Status.PENDING);
        job.setMaxRetries(Math.max(0, Math.min(10, maxRetries)));
        try {
            job.setInputJson(objectMapper.writeValueAsString(input));
        } catch (Exception e) {
            job.setInputJson("{}");
        }
        WorkflowJob saved = repository.save(job);
        log.info("Enqueued job {} for workflow {} (maxRetries={})", saved.getId(), workflowName, job.getMaxRetries());
        return saved.getId();
    }

    /** Resets a FAILED job back to PENDING so it can be re-executed asynchronously. */
    @Transactional
    public Optional<WorkflowJob> prepareRetry(Long jobId) {
        Optional<WorkflowJob> found = repository.findById(jobId);
        if (found.isEmpty()) {
            return Optional.empty();
        }
        WorkflowJob job = found.get();
        if (job.getStatus() != WorkflowJob.Status.FAILED) {
            throw new IllegalStateException("Only FAILED jobs can be retried (current status: " + job.getStatus() + ")");
        }
        if (!registry.containsKey(job.getWorkflowName())) {
            throw new IllegalStateException("No background runner registered for workflow " + job.getWorkflowName());
        }
        job.setStatus(WorkflowJob.Status.PENDING);
        job.setAttemptCount(0);
        job.setErrorMessage(null);
        job.setCompletedAt(null);
        job.setNextRetryAt(null);
        return Optional.of(repository.save(job));
    }

    /** Executes a previously registered workflow job asynchronously (used by manual retry). */
    @Async("workflowExecutor")
    public void executeRegisteredAsync(Long jobId) {
        WorkflowJob job = repository.findById(jobId).orElse(null);
        if (job == null) {
            return;
        }
        RegisteredWorkflow registered = registry.get(job.getWorkflowName());
        if (registered == null) {
            log.warn("No runner registered for workflow {}", job.getWorkflowName());
            return;
        }
        int retries = job.getMaxRetries() != null ? job.getMaxRetries() : registered.defaultMaxRetries();
        runAttempt(jobId, registered.runner(), retries);
    }

    /**
     * Executes a job asynchronously; failed attempts schedule non-blocking exponential backoff retries
     * via {@link TaskScheduler} instead of blocking worker threads.
     */
    @Async("workflowExecutor")
    public void executeAsync(Long jobId, Function<Map<String, Object>, WorkflowResult> runner, int maxRetries) {
        runAttempt(jobId, runner, Math.max(0, maxRetries));
    }

    /** Recovers jobs left stuck in RUNNING state after a process crash or restart. */
    @EventListener(ApplicationReadyEvent.class)
    public void recoverInterruptedJobs() {
        List<Long> recovered = requiresNewTx.execute(status -> {
            List<WorkflowJob> stuck = repository.findByStatus(WorkflowJob.Status.RUNNING);
            List<Long> ids = new ArrayList<>();
            for (WorkflowJob job : stuck) {
                job.setStatus(WorkflowJob.Status.PENDING);
                job.setNextRetryAt(LocalDateTime.now());
                job.setErrorMessage("Recovered after unexpected shutdown");
                repository.save(job);
                ids.add(job.getId());
            }
            return ids;
        });
        if (recovered != null && !recovered.isEmpty()) {
            log.warn("Recovered {} stuck RUNNING workflow job(s) on startup", recovered.size());
            dispatchDueRetries();
        }
    }

    /** Polls for persisted PENDING retries whose {@code nextRetryAt} timestamp is due. */
    @Scheduled(fixedDelay = 15_000L)
    public void dispatchDueRetries() {
        List<WorkflowJob> due = repository.findByStatusAndNextRetryAtLessThanEqual(
                WorkflowJob.Status.PENDING, LocalDateTime.now());
        for (WorkflowJob job : due) {
            RegisteredWorkflow registered = registry.get(job.getWorkflowName());
            if (registered == null) {
                continue;
            }
            int retries = job.getMaxRetries() != null ? job.getMaxRetries() : registered.defaultMaxRetries();
            taskScheduler.schedule(() -> runAttempt(job.getId(), registered.runner(), retries), Instant.now());
        }
    }

    private void runAttempt(Long jobId, Function<Map<String, Object>, WorkflowResult> runner, int maxRetries) {
        if (!inFlightJobs.add(jobId)) {
            return;
        }
        Long retryDelayMs = null;
        try {
            int maxAttempts = Math.max(1, maxRetries + 1);
            ClaimedJob claimed = requiresNewTx.execute(status -> {
                WorkflowJob job = repository.findById(jobId).orElse(null);
                if (job == null || job.getStatus() != WorkflowJob.Status.PENDING) {
                    return null;
                }
                if (job.getNextRetryAt() != null && job.getNextRetryAt().isAfter(LocalDateTime.now())) {
                    return null;
                }
                int nextAttempt = (job.getAttemptCount() == null ? 0 : job.getAttemptCount()) + 1;
                job.setStatus(WorkflowJob.Status.RUNNING);
                job.setStartedAt(LocalDateTime.now());
                job.setNextRetryAt(null);
                job.setAttemptCount(nextAttempt);
                repository.save(job);
                Map<String, Object> input;
                try {
                    input = job.getInputJson() != null && !job.getInputJson().isEmpty()
                            ? objectMapper.readValue(job.getInputJson(), MAP_TYPE)
                            : new HashMap<>();
                } catch (Exception e) {
                    input = new HashMap<>();
                }
                return new ClaimedJob(job.getWorkflowName(), nextAttempt, input);
            });

            if (claimed == null) {
                return;
            }

            WorkflowResult result;
            try {
                WorkflowResult guarded = WorkflowExecutionContext.runGuarded(
                        claimed.workflowName(), () -> runner.apply(claimed.input()));
                result = guarded != null ? guarded : WorkflowResult.ok("Skipped recursive trigger", null);
            } catch (Exception e) {
                result = WorkflowResult.failed(e.getMessage());
            }

            final WorkflowResult finalResult = result;
            retryDelayMs = requiresNewTx.execute(status -> {
                WorkflowJob job = repository.findById(jobId).orElse(null);
                if (job == null) {
                    return null;
                }
                if (finalResult.success()) {
                    job.setStatus(WorkflowJob.Status.SUCCEEDED);
                    job.setCompletedAt(LocalDateTime.now());
                    job.setNextRetryAt(null);
                    job.setErrorMessage(null);
                    try {
                        job.setResultJson(objectMapper.writeValueAsString(finalResult.result()));
                    } catch (Exception e) {
                        job.setResultJson(null);
                    }
                    repository.save(job);
                    log.info("Job {} succeeded on attempt {}: {}", jobId, claimed.attempt(), finalResult.message());
                    return null;
                }

                if (claimed.attempt() < maxAttempts) {
                    long backoffMs = Math.min(30_000L, 1000L * (1L << Math.min(claimed.attempt() - 1, 5)));
                    job.setStatus(WorkflowJob.Status.PENDING);
                    job.setErrorMessage(finalResult.message());
                    job.setCompletedAt(null);
                    job.setNextRetryAt(LocalDateTime.now().plusNanos(backoffMs * 1_000_000L));
                    repository.save(job);
                    log.warn("Job {} failed (attempt {}/{}): {}. Scheduled retry in {} ms.",
                            jobId, claimed.attempt(), maxAttempts, finalResult.message(), backoffMs);
                    return backoffMs;
                }

                job.setStatus(WorkflowJob.Status.FAILED);
                job.setCompletedAt(LocalDateTime.now());
                job.setNextRetryAt(null);
                job.setErrorMessage(finalResult.message());
                repository.save(job);
                log.error("Job {} failed after {} attempts: {}", jobId, claimed.attempt(), finalResult.message());
                return null;
            });
        } finally {
            inFlightJobs.remove(jobId);
        }

        if (retryDelayMs != null) {
            taskScheduler.schedule(
                    () -> runAttempt(jobId, runner, maxRetries),
                    Instant.now().plusMillis(retryDelayMs));
        }
    }
}
`;

    files['WorkflowJobController.java'] = String.raw`package ${p};

import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/** REST API for inspecting and retrying background workflow jobs. */
@RestController
@RequestMapping("/api/workflow-jobs")
public class WorkflowJobController {

    private final WorkflowJobRepository repository;
    private final WorkflowJobService jobService;

    public WorkflowJobController(WorkflowJobRepository repository, WorkflowJobService jobService) {
        this.repository = repository;
        this.jobService = jobService;
    }

    @GetMapping
    public List<WorkflowJob> listAll() {
        return repository.findAll();
    }

    @GetMapping("/{id}")
    public ResponseEntity<WorkflowJob> getById(@PathVariable Long id) {
        return repository.findById(id)
                .map(ResponseEntity::ok)
                .orElse(ResponseEntity.notFound().build());
    }

    @GetMapping("/workflow/{name}")
    public List<WorkflowJob> listByWorkflow(@PathVariable String name) {
        return repository.findByWorkflowNameOrderByCreatedAtDesc(name);
    }

    @GetMapping("/status/{status}")
    public List<WorkflowJob> listByStatus(@PathVariable String status) {
        WorkflowJob.Status s;
        try {
            s = WorkflowJob.Status.valueOf(status.toUpperCase());
        } catch (IllegalArgumentException e) {
            return List.of();
        }
        return repository.findByStatusOrderByCreatedAtDesc(s);
    }

    @PostMapping("/{id}/retry")
    public ResponseEntity<Map<String, Object>> retry(@PathVariable Long id) {
        try {
            Optional<WorkflowJob> prepared = jobService.prepareRetry(id);
            if (prepared.isEmpty()) {
                return ResponseEntity.notFound().build();
            }
            WorkflowJob job = prepared.get();
            jobService.executeRegisteredAsync(job.getId());
            Map<String, Object> body = new LinkedHashMap<>();
            body.put("success", true);
            body.put("jobId", job.getId());
            body.put("status", job.getStatus().name());
            body.put("message", "Job queued for retry");
            return ResponseEntity.status(HttpStatus.ACCEPTED).body(body);
        } catch (IllegalStateException e) {
            Map<String, Object> err = new LinkedHashMap<>();
            err.put("success", false);
            err.put("message", e.getMessage());
            return ResponseEntity.status(HttpStatus.CONFLICT).body(err);
        }
    }
}
`;
  }

  return files;
}
