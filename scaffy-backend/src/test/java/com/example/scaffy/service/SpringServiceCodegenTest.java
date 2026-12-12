package com.example.scaffy.service;

import com.example.scaffy.model.*;
import com.example.scaffy.service.addon.AuthRolesAddon;
import com.example.scaffy.service.addon.SafeRegenerationAddon;
import com.example.scaffy.service.addon.WorkflowIntegrationAddon;
import com.example.scaffy.service.impl.SpringBootCodeGenerator;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.*;
import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.*;

class SpringServiceCodegenTest {

    private SpringBootCodeGenerator generator() {
        return new SpringBootCodeGenerator(List.of(
                new AuthRolesAddon(),
                new WorkflowIntegrationAddon(),
                new SafeRegenerationAddon()
        ));
    }

    private EntityDto productEntity() {
        EntityDto e = new EntityDto();
        e.setName("Product");
        e.setTableName("products");
        e.setAttributes(List.of(
                attr("id", "Long", true, false),
                attr("name", "String", false, false),
                attr("price", "BigDecimal", false, false),
                attr("stock", "Integer", false, false)
        ));
        return e;
    }

    private EntityDto orderEntity() {
        EntityDto e = new EntityDto();
        e.setName("Order");
        e.setTableName("orders");
        AttributeDto status = attr("status", "Enum", false, true);
        status.setEnumValues(List.of("PENDING", "CONFIRMED", "CANCELLED"));
        e.setAttributes(List.of(
                attr("id", "Long", true, false),
                attr("quantity", "Integer", false, false),
                attr("customerEmail", "String", false, false),
                status
        ));
        return e;
    }

    private EntityDto orderItemEntity() {
        EntityDto e = new EntityDto();
        e.setName("OrderItem");
        e.setTableName("order_items");
        e.setAttributes(List.of(
                attr("id", "Long", true, false),
                attr("sku", "String", false, false)
        ));
        return e;
    }

    private AttributeDto attr(String name, String type, boolean pk, boolean nullable) {
        AttributeDto a = new AttributeDto();
        a.setName(name);
        a.setType(type);
        a.setPrimaryKey(pk);
        a.setNullable(nullable);
        return a;
    }

    private ServiceOperationSpecDto crudOp(String id, String role, String httpMethod, String subPath, int status, boolean readOnly) {
        ServiceOperationSpecDto op = new ServiceOperationSpecDto();
        op.setId(id);
        op.setMethodName(role);
        op.setName(role);
        op.setEnabled(true);
        op.setCrudRole(role);
        op.setCustomized(false);
        op.setReadOnly(readOnly);
        ServiceOperationSpecDto.OperationExposureDto exp = new ServiceOperationSpecDto.OperationExposureDto();
        exp.setKind("rest");
        exp.setHttpMethod(httpMethod);
        exp.setSubPath(subPath);
        exp.setStatusCode(status);
        op.setExposure(exp);
        return op;
    }

    private ServiceSpecDto defaultEntityService(String id, String entityName, List<String> roles) {
        ServiceSpecDto svc = new ServiceSpecDto();
        svc.setId(id);
        svc.setName(entityName + "Service");
        svc.setKind("entity");
        svc.setEntityName(entityName);
        svc.setBasePath("/api/" + entityName.toLowerCase(Locale.ROOT) + "s");
        svc.setEnabled(true);
        List<ServiceOperationSpecDto> ops = new ArrayList<>();
        if (roles.contains("getAll")) ops.add(crudOp(id + "_getAll", "getAll", "GET", "", 200, true));
        if (roles.contains("getById")) ops.add(crudOp(id + "_getById", "getById", "GET", "/{id}", 200, true));
        if (roles.contains("create")) ops.add(crudOp(id + "_create", "create", "POST", "", 201, false));
        if (roles.contains("update")) ops.add(crudOp(id + "_update", "update", "PUT", "/{id}", 200, false));
        if (roles.contains("delete")) ops.add(crudOp(id + "_delete", "delete", "DELETE", "/{id}", 204, false));
        svc.setOperations(ops);
        return svc;
    }

    @Test
    void defaultUntouchedCrud_emitsCleanStandardServicesWithZeroBloat() throws Exception {
        DiagramDto diagram = new DiagramDto();
        diagram.setProjectName("ShopApp");
        diagram.setBasePackage("com.example.shop");
        diagram.setEntities(List.of(productEntity()));
        diagram.setRelationships(List.of());
        diagram.setEnabledFeatures(Map.of("openApi", true, "mockitoTests", true));
        diagram.setServices(List.of(defaultEntityService("svc_prod", "Product", List.of("getAll", "getById", "create", "update", "delete"))));

        Map<String, String> files = generator().buildProjectFiles(diagram);
        String pkg = "src/main/java/com/example/shop/";

        assertTrue(files.containsKey(pkg + "service/ProductService.java"));
        assertTrue(files.containsKey(pkg + "service/impl/ProductServiceImpl.java"));
        assertTrue(files.containsKey(pkg + "controller/ProductController.java"));
        assertTrue(files.containsKey("src/test/java/com/example/shop/service/ProductServiceImplTest.java"));

        // Zero unnecessary support bloat
        assertFalse(files.keySet().stream().anyMatch(k -> k.contains("/workflow/")));
        assertFalse(files.containsKey(pkg + "exception/BusinessException.java"));
        assertFalse(files.containsKey(pkg + "service/support/ExternalHttpClient.java"));
        assertFalse(files.containsKey(pkg + "service/support/EmailService.java"));

        String impl = files.get(pkg + "service/impl/ProductServiceImpl.java");
        assertTrue(impl.contains("productRepository.findAll(pageable)"));
        assertTrue(impl.contains("productMapper.toEntity(dto)"));
        assertFalse(impl.contains("Map<String, Object> ctx"));
    }

    @Test
    void deletedCrudOperation_isOmittedFromServiceImplControllerAndTests() throws Exception {
        DiagramDto diagram = new DiagramDto();
        diagram.setProjectName("ShopApp");
        diagram.setBasePackage("com.example.shop");
        diagram.setEntities(List.of(orderEntity()));
        diagram.setRelationships(List.of());
        diagram.setEnabledFeatures(Map.of("mockitoTests", true));
        // Omit "delete"
        diagram.setServices(List.of(defaultEntityService("svc_order", "Order", List.of("getAll", "getById", "create", "update"))));

        Map<String, String> files = generator().buildProjectFiles(diagram);
        String pkg = "src/main/java/com/example/shop/";

        assertFalse(files.get(pkg + "service/OrderService.java").contains("delete("));
        assertFalse(files.get(pkg + "service/impl/OrderServiceImpl.java").contains("void delete("));
        assertFalse(files.get(pkg + "controller/OrderController.java").contains("@DeleteMapping"));
        assertFalse(files.get("src/test/java/com/example/shop/service/OrderServiceImplTest.java").contains("testDelete"));

        // Remaining methods are intact
        assertTrue(files.get(pkg + "service/OrderService.java").contains("create(OrderRequestDto dto)"));
        assertTrue(files.get(pkg + "controller/OrderController.java").contains("@PostMapping"));
    }

    @Test
    void disabledEntityService_keepsEntityAndRepositoryButSkipsServiceControllerAndTest() throws Exception {
        DiagramDto diagram = new DiagramDto();
        diagram.setProjectName("ShopApp");
        diagram.setBasePackage("com.example.shop");
        diagram.setEntities(List.of(orderEntity(), orderItemEntity()));
        diagram.setRelationships(List.of());
        diagram.setEnabledFeatures(Map.of("mockitoTests", true));

        ServiceSpecDto orderSvc = defaultEntityService("svc_order", "Order", List.of("getAll", "create"));
        ServiceSpecDto itemSvc = defaultEntityService("svc_item", "OrderItem", List.of("getAll", "create"));
        itemSvc.setEnabled(false);
        diagram.setServices(List.of(orderSvc, itemSvc));

        Map<String, String> files = generator().buildProjectFiles(diagram);
        String pkg = "src/main/java/com/example/shop/";

        // OrderItem keeps Entity + Repository
        assertTrue(files.containsKey(pkg + "entity/OrderItem.java"));
        assertTrue(files.containsKey(pkg + "repository/OrderItemRepository.java"));
        // OrderItem skips Service, ServiceImpl, Controller, Test
        assertFalse(files.containsKey(pkg + "service/OrderItemService.java"));
        assertFalse(files.containsKey(pkg + "service/impl/OrderItemServiceImpl.java"));
        assertFalse(files.containsKey(pkg + "controller/OrderItemController.java"));
        assertFalse(files.containsKey("src/test/java/com/example/shop/service/OrderItemServiceImplTest.java"));

        // Order still has everything
        assertTrue(files.containsKey(pkg + "service/OrderService.java"));
        assertTrue(files.containsKey(pkg + "controller/OrderController.java"));
    }

    @Test
    void customizedCrudCustomEndpointStateMachinePeerCallAndStandaloneService_compilesPassesTestsAndBoots(@TempDir Path tempDir) throws Exception {
        DiagramDto diagram = new DiagramDto();
        diagram.setProjectName("CommerceApp");
        diagram.setBasePackage("com.example.commerce");
        diagram.setEntities(List.of(productEntity(), orderEntity(), orderItemEntity()));

        RelationshipDto orderToProduct = new RelationshipDto();
        orderToProduct.setFrom("Order");
        orderToProduct.setTo("Product");
        orderToProduct.setType("MANY_TO_ONE");
        orderToProduct.setFromField("product");
        orderToProduct.setToField("orders");
        orderToProduct.setFromNullable(true);
        orderToProduct.setToNullable(true);
        diagram.setRelationships(List.of(orderToProduct));

        diagram.setEnabledFeatures(Map.of(
                "openApi", true,
                "mockitoTests", true,
                "flywayMigration", true,
                "authRoles", true,
                "safeRegeneration", true
        ));

        // State machine for Order.status
        StateMachineSpecDto orderSm = new StateMachineSpecDto();
        orderSm.setId("sm_order_status");
        orderSm.setName("Order Lifecycle");
        orderSm.setEntity("Order");
        orderSm.setField("status");
        orderSm.setInitialState("PENDING");
        orderSm.setTransitions(List.of(
                new StateMachineSpecDto.TransitionDto("PENDING", "CONFIRMED"),
                new StateMachineSpecDto.TransitionDto("PENDING", "CANCELLED"),
                new StateMachineSpecDto.TransitionDto("CONFIRMED", "CANCELLED")
        ));
        diagram.setStateMachines(List.of(orderSm));

        // 1. ProductService: default CRUD
        ServiceSpecDto productSvc = defaultEntityService("svc_prod", "Product", List.of("getAll", "getById", "create", "update", "delete"));

        // 2. OrderService: delete removed, create customized with stock check + decrement + email, plus custom POST /{id}/cancel
        ServiceSpecDto orderSvc = defaultEntityService("svc_order", "Order", List.of("getAll", "getById", "update"));

        // Customized OrderService.create
        ServiceOperationSpecDto customCreate = crudOp("op_order_create", "create", "POST", "", 201, false);
        customCreate.setCustomized(true);
        customCreate.setParams(List.of(new ServiceOperationSpecDto.MethodParamDto("dto", "OrderRequestDto", "body", true)));
        customCreate.setReturnType("OrderResponseDto");
        customCreate.setNodes(List.of(
                node("n1", "entry.method", "POST /api/orders", Map.of()),
                node("n2", "data.find", "Load Product", Map.of(
                        "entity", "Product", "mode", "byId", "id", "{{dto.productId}}", "orThrowNotFound", true, "output", "product"
                )),
                node("n3", "logic.if", "Check Stock", Map.of(
                        "match", "all",
                        "conditions", List.of(Map.of("left", "{{product.stock}}", "op", "lt", "right", "{{dto.quantity}}"))
                )),
                node("n4", "control.throw", "Insufficient Stock", Map.of(
                        "errorType", "business", "httpStatus", 409, "message", "Insufficient stock for {{product.name}}"
                )),
                node("n5", "logic.math", "Compute Remaining Stock", Map.of(
                        "left", "{{product.stock}}", "op", "-", "right", "{{dto.quantity}}", "output", "remaining"
                )),
                node("n6", "data.update", "Decrement Stock", Map.of(
                        "entity", "Product", "target", "{{product}}",
                        "fields", List.of(Map.of("name", "stock", "value", "{{remaining}}"))
                )),
                node("n7", "map.toEntity", "Map Order DTO", Map.of(
                        "entity", "Order", "dtoVar", "{{dto}}", "resolveRelations", true, "output", "order"
                )),
                node("n8", "data.save", "Save Order", Map.of(
                        "entity", "Order", "target", "{{order}}", "output", "saved"
                )),
                node("n9", "notify.email", "Send Confirmation", Map.of(
                        "to", "{{dto.customerEmail}}", "subject", "Order confirmed", "body", "Order #{{saved.id}} received"
                )),
                node("n10", "control.return", "Return Order DTO", Map.of(
                        "returnExpr", "{{saved}}", "mapWithMapper", true
                ))
        ));
        customCreate.setEdges(List.of(
                edge("e1", "n1", "next", "n2"),
                edge("e2", "n2", "next", "n3"),
                edge("e3", "n3", "true", "n4"),
                edge("e4", "n3", "false", "n5"),
                edge("e5", "n5", "next", "n6"),
                edge("e6", "n6", "next", "n7"),
                edge("e7", "n7", "next", "n8"),
                edge("e8", "n8", "next", "n9"),
                edge("e9", "n9", "next", "n10")
        ));

        // Custom POST /api/orders/{id}/cancel with custom Request DTO + StateMachine transition
        ServiceOperationSpecDto cancelOp = new ServiceOperationSpecDto();
        cancelOp.setId("op_order_cancel");
        cancelOp.setMethodName("cancelOrder");
        cancelOp.setName("Cancel Order");
        cancelOp.setEnabled(true);
        cancelOp.setCustomized(true);
        cancelOp.setParams(List.of(
                new ServiceOperationSpecDto.MethodParamDto("id", "Long", "path", true),
                new ServiceOperationSpecDto.MethodParamDto("request", "CancelOrderRequestDto", "body", true)
        ));
        cancelOp.setCustomInputFields(List.of(
                new ServiceOperationSpecDto.CustomDtoFieldDto("reason", "String", true)
        ));
        cancelOp.setReturnType("OrderResponseDto");
        ServiceOperationSpecDto.OperationExposureDto cancelExp = new ServiceOperationSpecDto.OperationExposureDto();
        cancelExp.setKind("rest");
        cancelExp.setHttpMethod("POST");
        cancelExp.setSubPath("/{id}/cancel");
        cancelExp.setStatusCode(200);
        cancelOp.setExposure(cancelExp);
        cancelOp.setNodes(List.of(
                node("c1", "entry.method", "POST /api/orders/{id}/cancel", Map.of()),
                node("c2", "data.find", "Load Order", Map.of(
                        "entity", "Order", "mode", "byId", "id", "{{id}}", "orThrowNotFound", true, "output", "order"
                )),
                node("c3", "state.transition", "Transition to CANCELLED", Map.of(
                        "stateMachineId", "sm_order_status", "target", "{{order}}", "toState", "CANCELLED"
                )),
                node("c4", "control.return", "Return Cancelled Order", Map.of(
                        "returnExpr", "{{order}}", "mapWithMapper", true
                ))
        ));
        cancelOp.setEdges(List.of(
                edge("ce1", "c1", "next", "c2"),
                edge("ce2", "c2", "next", "c3"),
                edge("ce3", "c3", "ok", "c4")
        ));

        List<ServiceOperationSpecDto> orderOps = new ArrayList<>(orderSvc.getOperations());
        orderOps.add(customCreate);
        orderOps.add(cancelOp);
        orderSvc.setOperations(orderOps);

        // 3. OrderItemService disabled
        ServiceSpecDto itemSvc = defaultEntityService("svc_item", "OrderItem", List.of("getAll"));
        itemSvc.setEnabled(false);

        // 4. Standalone CheckoutService calling OrderService.getById via service.call
        ServiceSpecDto checkoutSvc = new ServiceSpecDto();
        checkoutSvc.setId("svc_checkout");
        checkoutSvc.setName("CheckoutService");
        checkoutSvc.setKind("standalone");
        checkoutSvc.setBasePath("/api/checkout");
        checkoutSvc.setEnabled(true);

        ServiceOperationSpecDto inspectOrderOp = new ServiceOperationSpecDto();
        inspectOrderOp.setId("op_checkout_inspect");
        inspectOrderOp.setMethodName("inspectOrder");
        inspectOrderOp.setName("Inspect Order");
        inspectOrderOp.setEnabled(true);
        inspectOrderOp.setCustomized(true);
        inspectOrderOp.setReadOnly(true);
        inspectOrderOp.setParams(List.of(new ServiceOperationSpecDto.MethodParamDto("orderId", "Long", "path", true)));
        inspectOrderOp.setReturnType("OrderResponseDto");
        ServiceOperationSpecDto.OperationExposureDto inspectExp = new ServiceOperationSpecDto.OperationExposureDto();
        inspectExp.setKind("rest");
        inspectExp.setHttpMethod("GET");
        inspectExp.setSubPath("/orders/{orderId}");
        inspectExp.setStatusCode(200);
        inspectOrderOp.setExposure(inspectExp);
        inspectOrderOp.setNodes(List.of(
                node("s1", "entry.method", "GET /api/checkout/orders/{orderId}", Map.of()),
                node("s2", "service.call", "Call OrderService.getById", Map.of(
                        "targetServiceId", "svc_order",
                        "targetOperationId", "svc_order_getById",
                        "callArgs", List.of(Map.of("name", "id", "value", "{{orderId}}")),
                        "output", "orderDto"
                )),
                node("s3", "control.return", "Return Order DTO", Map.of(
                        "returnExpr", "{{orderDto}}", "mapWithMapper", false
                ))
        ));
        inspectOrderOp.setEdges(List.of(
                edge("se1", "s1", "next", "s2"),
                edge("se2", "s2", "next", "s3")
        ));
        checkoutSvc.setOperations(List.of(inspectOrderOp));

        diagram.setServices(List.of(productSvc, orderSvc, itemSvc, checkoutSvc));

        Map<String, String> files = generator().buildProjectFiles(diagram);
        String pkg = "src/main/java/com/example/commerce/";

        // Verify structural assertions
        assertTrue(files.containsKey(pkg + "dto/CancelOrderRequestDto.java"));
        assertTrue(files.containsKey(pkg + "exception/BusinessException.java"));
        assertTrue(files.containsKey(pkg + "service/statemachine/OrderStatusStateMachine.java"));
        assertTrue(files.containsKey(pkg + "service/support/EmailService.java"));
        assertTrue(files.containsKey(pkg + "service/CheckoutService.java"));
        assertTrue(files.containsKey(pkg + "controller/CheckoutController.java"));
        assertTrue(files.containsKey(".scaffy/manifest.json"));
        assertFalse(files.containsKey(pkg + "service/OrderItemService.java"));
        assertFalse(files.get(pkg + "service/OrderService.java").contains("delete("));
        assertTrue(files.get(pkg + "service/impl/OrderServiceImpl.java").contains("BusinessException(HttpStatus.CONFLICT"));
        assertTrue(files.get(pkg + "service/impl/CheckoutServiceImpl.java").contains("orderService.getById(orderId)"));
        assertTrue(files.get("pom.xml").contains("spring-boot-starter-mail"));

        // Write generated project to tempDir
        for (Map.Entry<String, String> entry : files.entrySet()) {
            Path target = tempDir.resolve(entry.getKey());
            Files.createDirectories(target.getParent());
            Files.writeString(target, entry.getValue(), StandardCharsets.UTF_8);
        }

        // Inject real @SpringBootTest verifying Flyway + ddl-auto=validate + live service logic!
        Path integrationTest = tempDir.resolve("src/test/java/com/example/commerce/CommerceIntegrationTest.java");
        Files.createDirectories(integrationTest.getParent());
        Files.writeString(integrationTest, """
                package com.example.commerce;

                import com.example.commerce.dto.*;
                import com.example.commerce.entity.OrderStatus;
                import com.example.commerce.exception.BusinessException;
                import com.example.commerce.service.CheckoutService;
                import com.example.commerce.service.OrderService;
                import com.example.commerce.service.ProductService;
                import org.junit.jupiter.api.Test;
                import org.springframework.beans.factory.annotation.Autowired;
                import org.springframework.boot.test.context.SpringBootTest;
                import org.springframework.http.HttpStatus;
                import org.springframework.test.context.TestPropertySource;

                import java.math.BigDecimal;

                import static org.junit.jupiter.api.Assertions.*;

                @SpringBootTest
                @TestPropertySource(properties = {
                        "spring.jpa.hibernate.ddl-auto=validate",
                        "spring.flyway.enabled=true"
                })
                class CommerceIntegrationTest {

                    @Autowired private ProductService productService;
                    @Autowired private OrderService orderService;
                    @Autowired private CheckoutService checkoutService;

                    @Test
                    void endToEndServiceWorkflowExecutesAndEnforcesBusinessRules() {
                        ProductResponseDto prod = productService.create(ProductRequestDto.builder()
                                .name("Mechanical Keyboard")
                                .price(new BigDecimal("149.99"))
                                .stock(5)
                                .build());
                        assertNotNull(prod.getId());

                        // 1. Insufficient stock throws 409 BusinessException
                        BusinessException conflict = assertThrows(BusinessException.class, () ->
                                orderService.create(OrderRequestDto.builder()
                                        .productId(prod.getId())
                                        .quantity(10)
                                        .customerEmail("buyer@example.com")
                                        .build()));
                        assertEquals(HttpStatus.CONFLICT, conflict.getStatus());
                        assertTrue(conflict.getMessage().contains("Mechanical Keyboard"));

                        // 2. Valid order decrements stock & sets initial state PENDING
                        OrderResponseDto order = orderService.create(OrderRequestDto.builder()
                                .productId(prod.getId())
                                .quantity(2)
                                .customerEmail("buyer@example.com")
                                .build());
                        assertEquals(OrderStatus.PENDING, order.getStatus());
                        assertEquals(3, productService.getById(prod.getId()).getStock());

                        // 3. Standalone CheckoutService calls OrderService.getById
                        OrderResponseDto inspected = checkoutService.inspectOrder(order.getId());
                        assertEquals(order.getId(), inspected.getId());

                        // 4. Custom cancelOrder transitions PENDING -> CANCELLED via StateMachine
                        OrderResponseDto cancelled = orderService.cancelOrder(
                                order.getId(),
                                CancelOrderRequestDto.builder().reason("Changed mind").build());
                        assertEquals(OrderStatus.CANCELLED, cancelled.getStatus());
                    }
                }
                """, StandardCharsets.UTF_8);

        // Execute real Maven compile + unit tests + @SpringBootTest integration test!
        ProcessBuilder pb = new ProcessBuilder("mvn", "-B", "-q", "clean", "test");
        // The generated application uses H2, independently of Scaffy's PostgreSQL connection.
        pb.environment().keySet().removeIf(key -> key.startsWith("SPRING_DATASOURCE_"));
        pb.directory(tempDir.toFile());
        pb.redirectErrorStream(true);
        Process proc = pb.start();
        String output = new String(proc.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        boolean finished = proc.waitFor(180, TimeUnit.SECONDS);
        assertTrue(finished, "Generated project Maven test timed out:\n" + output);
        assertEquals(0, proc.exitValue(), "Generated project failed `mvn clean test`:\n" + output);
    }

    private ServiceOperationSpecDto.ServiceNodeDto node(String id, String kind, String title, Map<String, Object> config) {
        return new ServiceOperationSpecDto.ServiceNodeDto(id, kind, title, config);
    }

    private ServiceOperationSpecDto.ServiceEdgeDto edge(String id, String src, String handle, String tgt) {
        return new ServiceOperationSpecDto.ServiceEdgeDto(id, src, handle, tgt);
    }
}
