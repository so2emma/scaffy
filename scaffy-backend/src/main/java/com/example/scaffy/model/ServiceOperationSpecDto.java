package com.example.scaffy.model;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import lombok.AllArgsConstructor;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * Specification for a single method/operation inside a {@link ServiceSpecDto}.
 */
@Data
@NoArgsConstructor
@AllArgsConstructor
@JsonIgnoreProperties(ignoreUnknown = true)
public class ServiceOperationSpecDto {
    private String id;
    /** Java method name, e.g. {@code create}, {@code cancelOrder}, {@code getById}. */
    private String methodName;
    private String name;
    private String description;
    private boolean enabled = true;
    /** Standard CRUD role ({@code getAll}, {@code getById}, {@code create}, {@code update}, {@code delete}) or null for custom ops. */
    private String crudRole;
    /** {@code false} for untouched auto-scaffolded CRUD; {@code true} once the user edits the flow or signature. */
    private boolean customized;
    private List<MethodParamDto> params = new ArrayList<>();
    private List<CustomDtoFieldDto> customInputFields = new ArrayList<>();
    /** Java return type: {@code void}, {@code OrderResponseDto}, {@code Page<OrderResponseDto>}, {@code List<OrderResponseDto>}, {@code Map<String, Object>}, etc. */
    private String returnType;
    private boolean readOnly;
    private OperationExposureDto exposure;
    private List<ServiceNodeDto> nodes = new ArrayList<>();
    private List<ServiceEdgeDto> edges = new ArrayList<>();
    private BackgroundJobDto backgroundJob;

    @Data
    @NoArgsConstructor
    @AllArgsConstructor
    @JsonIgnoreProperties(ignoreUnknown = true)
    public static class MethodParamDto {
        private String name;
        private String type;
        /** {@code path}, {@code query}, {@code body}, {@code pageable}, or {@code internal}. */
        private String source;
        private boolean required = true;
    }

    @Data
    @NoArgsConstructor
    @AllArgsConstructor
    @JsonIgnoreProperties(ignoreUnknown = true)
    public static class CustomDtoFieldDto {
        private String name;
        private String type;
        private boolean required;
    }

    @Data
    @NoArgsConstructor
    @AllArgsConstructor
    @JsonIgnoreProperties(ignoreUnknown = true)
    public static class OperationExposureDto {
        /** {@code rest}, {@code internal}, {@code schedule}, {@code webhook}, or {@code entityEvent}. */
        private String kind;
        private String httpMethod;
        private String subPath;
        private Integer statusCode;
        private String openApiSummary;
        private String cron;
        private String webhookPath;
        private String webhookSecret;
        private String eventEntity;
        private String eventType;
    }

    @Data
    @NoArgsConstructor
    @AllArgsConstructor
    @JsonIgnoreProperties(ignoreUnknown = true)
    public static class ServiceNodeDto {
        private String id;
        private String kind;
        private String title;
        /** Raw step config map matching frontend {@code NodeConfig}. */
        private Map<String, Object> config;
    }

    @Data
    @NoArgsConstructor
    @AllArgsConstructor
    @JsonIgnoreProperties(ignoreUnknown = true)
    public static class ServiceEdgeDto {
        private String id;
        private String source;
        private String sourceHandle;
        private String target;
    }

    @Data
    @NoArgsConstructor
    @AllArgsConstructor
    @JsonIgnoreProperties(ignoreUnknown = true)
    public static class BackgroundJobDto {
        private boolean enabled;
        private Integer maxRetries;
    }
}
