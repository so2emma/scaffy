package com.example.scaffy.model;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import lombok.AllArgsConstructor;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.ArrayList;
import java.util.List;

/**
 * Specification for a generated application service (either entity-backed CRUD + custom operations
 * or a standalone application service).
 */
@Data
@NoArgsConstructor
@AllArgsConstructor
@JsonIgnoreProperties(ignoreUnknown = true)
public class ServiceSpecDto {
    private String id;
    /** Service interface/class base name, e.g. {@code OrderService} or {@code CheckoutService}. */
    private String name;
    /** {@code "entity"} or {@code "standalone"}. */
    private String kind;
    /** Bound ERD entity name when {@code kind == "entity"}. */
    private String entityName;
    /** Base REST path for the controller, e.g. {@code /api/orders}. */
    private String basePath;
    /** When {@code false} for an entity service, Service/ServiceImpl/Controller/Test are omitted. */
    private boolean enabled = true;
    /** Active operations belonging to this service. */
    private List<ServiceOperationSpecDto> operations = new ArrayList<>();
}
