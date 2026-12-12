package com.example.scaffy.controller;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

import java.io.ByteArrayInputStream;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest
@AutoConfigureMockMvc
class ScaffolderControllerServiceTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    private static final String FRONTEND_SERVICE_PAYLOAD_JSON = """
            {
              "projectName": "ShopApp",
              "basePackage": "com.example.shop",
              "targetFramework": "SPRING_BOOT",
              "features": {
                "swagger": true,
                "flyway": true,
                "unitTests": true
              },
              "entities": [
                {
                  "name": "Product",
                  "tableName": "products",
                  "attributes": [
                    { "name": "id", "type": "Long", "primaryKey": true, "nullable": false },
                    { "name": "name", "type": "String", "primaryKey": false, "nullable": false },
                    { "name": "stock", "type": "Integer", "primaryKey": false, "nullable": false }
                  ]
                },
                {
                  "name": "Order",
                  "tableName": "orders",
                  "attributes": [
                    { "name": "id", "type": "Long", "primaryKey": true, "nullable": false },
                    { "name": "productId", "type": "Long", "primaryKey": false, "nullable": false },
                    { "name": "quantity", "type": "Integer", "primaryKey": false, "nullable": false },
                    { "name": "status", "type": "Enum", "primaryKey": false, "nullable": false, "enumValues": ["PENDING", "CONFIRMED", "CANCELLED"] }
                  ]
                },
                {
                  "name": "OrderItem",
                  "tableName": "order_items",
                  "attributes": [
                    { "name": "id", "type": "Long", "primaryKey": true, "nullable": false },
                    { "name": "sku", "type": "String", "primaryKey": false, "nullable": false }
                  ]
                }
              ],
              "relationships": [],
              "stateMachines": [
                {
                  "id": "sm-order-status",
                  "name": "Order Status",
                  "entity": "Order",
                  "field": "status",
                  "initialState": "PENDING",
                  "transitions": [
                    { "from": "PENDING", "to": "CONFIRMED" },
                    { "from": "PENDING", "to": "CANCELLED" }
                  ]
                }
              ],
              "services": [
                {
                  "id": "svc-product",
                  "name": "ProductService",
                  "kind": "entity",
                  "entityName": "Product",
                  "basePath": "/api/products",
                  "enabled": true,
                  "operations": [
                    {
                      "id": "op-prod-get-all",
                      "methodName": "getAll",
                      "name": "getAll",
                      "description": "List products",
                      "enabled": true,
                      "crudRole": "getAll",
                      "customized": false,
                      "params": [{ "name": "pageable", "type": "Pageable", "source": "pageable", "required": true }],
                      "returnType": "Page<ProductResponseDto>",
                      "readOnly": true,
                      "exposure": { "kind": "rest", "httpMethod": "GET", "subPath": "", "statusCode": 200 },
                      "nodes": [],
                      "edges": []
                    }
                  ]
                },
                {
                  "id": "svc-order",
                  "name": "OrderService",
                  "kind": "entity",
                  "entityName": "Order",
                  "basePath": "/api/orders",
                  "enabled": true,
                  "operations": [
                    {
                      "id": "op-order-get-by-id",
                      "methodName": "getById",
                      "name": "getById",
                      "description": "Get order by ID",
                      "enabled": true,
                      "crudRole": "getById",
                      "customized": false,
                      "params": [{ "name": "id", "type": "Long", "source": "path", "required": true }],
                      "returnType": "OrderResponseDto",
                      "readOnly": true,
                      "exposure": { "kind": "rest", "httpMethod": "GET", "subPath": "/{id}", "statusCode": 200 },
                      "nodes": [],
                      "edges": []
                    },
                    {
                      "id": "op-order-create",
                      "methodName": "create",
                      "name": "create",
                      "description": "Create order with stock guard",
                      "enabled": true,
                      "crudRole": "create",
                      "customized": true,
                      "params": [{ "name": "requestDto", "type": "OrderRequestDto", "source": "body", "required": true }],
                      "returnType": "OrderResponseDto",
                      "readOnly": false,
                      "exposure": { "kind": "rest", "httpMethod": "POST", "subPath": "", "statusCode": 201 },
                      "nodes": [
                        { "id": "n0", "kind": "entry.method", "title": "POST /api/orders", "config": {} },
                        { "id": "n1", "kind": "data.find", "title": "Load product", "config": { "entity": "Product", "mode": "byId", "id": "{{requestDto.productId}}", "output": "product", "orThrowNotFound": true } },
                        { "id": "n2", "kind": "logic.if", "title": "Check stock", "config": { "match": "all", "conditions": [{ "left": "{{product.stock}}", "op": "lt", "right": "{{requestDto.quantity}}" }] } },
                        { "id": "n3", "kind": "control.throw", "title": "Out of stock", "config": { "errorType": "business", "httpStatus": 409, "message": "Insufficient stock" } },
                        { "id": "n4", "kind": "map.toEntity", "title": "Map order", "config": { "entity": "Order", "dtoVar": "{{requestDto}}", "resolveRelations": true, "output": "entity" } },
                        { "id": "n5", "kind": "data.save", "title": "Save order", "config": { "entity": "Order", "target": "{{entity}}", "output": "saved" } },
                        { "id": "n6", "kind": "map.toDto", "title": "Map DTO", "config": { "entity": "Order", "target": "{{saved}}", "output": "result" } },
                        { "id": "n7", "kind": "control.return", "title": "Return", "config": { "returnExpr": "{{result}}", "mapWithMapper": false } }
                      ],
                      "edges": [
                        { "id": "e1", "source": "n0", "sourceHandle": "next", "target": "n1" },
                        { "id": "e2", "source": "n1", "sourceHandle": "next", "target": "n2" },
                        { "id": "e3", "source": "n2", "sourceHandle": "true", "target": "n3" },
                        { "id": "e4", "source": "n2", "sourceHandle": "false", "target": "n4" },
                        { "id": "e5", "source": "n4", "sourceHandle": "next", "target": "n5" },
                        { "id": "e6", "source": "n5", "sourceHandle": "next", "target": "n6" },
                        { "id": "e7", "source": "n6", "sourceHandle": "next", "target": "n7" }
                      ]
                    },
                    {
                      "id": "op-order-cancel",
                      "methodName": "cancelOrder",
                      "name": "cancelOrder",
                      "description": "Cancel order",
                      "enabled": true,
                      "customized": true,
                      "params": [{ "name": "id", "type": "Long", "source": "path", "required": true }],
                      "returnType": "OrderResponseDto",
                      "readOnly": false,
                      "exposure": { "kind": "rest", "httpMethod": "POST", "subPath": "/{id}/cancel", "statusCode": 200 },
                      "nodes": [
                        { "id": "c0", "kind": "entry.method", "title": "Cancel order", "config": {} },
                        { "id": "c1", "kind": "data.find", "title": "Find order", "config": { "entity": "Order", "mode": "byId", "id": "{{id}}", "output": "order", "orThrowNotFound": true } },
                        { "id": "c2", "kind": "state.transition", "title": "Mark cancelled", "config": { "stateMachineId": "sm-order-status", "target": "{{order}}", "toState": "CANCELLED" } },
                        { "id": "c3", "kind": "map.toDto", "title": "To DTO", "config": { "entity": "Order", "target": "{{order}}", "output": "dto" } },
                        { "id": "c4", "kind": "control.return", "title": "Return", "config": { "returnExpr": "{{dto}}", "mapWithMapper": false } }
                      ],
                      "edges": [
                        { "id": "ce1", "source": "c0", "sourceHandle": "next", "target": "c1" },
                        { "id": "ce2", "source": "c1", "sourceHandle": "next", "target": "c2" },
                        { "id": "ce3", "source": "c2", "sourceHandle": "next", "target": "c3" },
                        { "id": "ce4", "source": "c3", "sourceHandle": "next", "target": "c4" }
                      ]
                    }
                  ]
                },
                {
                  "id": "svc-order-item",
                  "name": "OrderItemService",
                  "kind": "entity",
                  "entityName": "OrderItem",
                  "basePath": "/api/order-items",
                  "enabled": false,
                  "operations": []
                },
                {
                  "id": "svc-checkout",
                  "name": "CheckoutService",
                  "kind": "standalone",
                  "basePath": "/api/checkout",
                  "enabled": true,
                  "operations": [
                    {
                      "id": "op-checkout-place",
                      "methodName": "placeOrder",
                      "name": "placeOrder",
                      "description": "Place order via OrderService",
                      "enabled": true,
                      "customized": true,
                      "params": [{ "name": "requestDto", "type": "OrderRequestDto", "source": "body", "required": true }],
                      "returnType": "OrderResponseDto",
                      "readOnly": false,
                      "exposure": { "kind": "rest", "httpMethod": "POST", "subPath": "", "statusCode": 201 },
                      "nodes": [
                        { "id": "k0", "kind": "entry.method", "title": "POST /api/checkout", "config": {} },
                        { "id": "k1", "kind": "service.call", "title": "Delegate to OrderService", "config": { "targetServiceId": "svc-order", "targetOperationId": "op-order-create", "callArgs": [{ "name": "requestDto", "value": "{{requestDto}}" }], "output": "created" } },
                        { "id": "k2", "kind": "control.return", "title": "Return created", "config": { "returnExpr": "{{created}}", "mapWithMapper": false } }
                      ],
                      "edges": [
                        { "id": "ke1", "source": "k0", "sourceHandle": "next", "target": "k1" },
                        { "id": "ke2", "source": "k1", "sourceHandle": "next", "target": "k2" }
                      ]
                    }
                  ]
                }
              ]
            }
            """;

    @Test
    void previewAllAndGenerateZipMatchOneToOneWithServicesSpec() throws Exception {
        // 1. POST /api/scaffold/preview/all with exact frontend JSON payload
        MvcResult previewRes = mockMvc.perform(post("/api/scaffold/preview/all")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(FRONTEND_SERVICE_PAYLOAD_JSON))
                .andExpect(status().isOk())
                .andReturn();

        Map<String, String> previewFiles = objectMapper.readValue(
                previewRes.getResponse().getContentAsString(),
                new TypeReference<>() {}
        );

        assertThat(previewFiles).isNotEmpty();

        // Single-root check: every generated file starts with shop_app/, zero detached src/ or workflow/ package
        assertThat(previewFiles.keySet()).allMatch(p -> p.startsWith("shop_app/"));
        assertThat(previewFiles.keySet()).noneMatch(p -> p.contains("/workflow/"));

        String pkg = "shop_app/src/main/java/com/example/shop";

        // Disabled OrderItemService omitted, while JPA entity + repository remain intact
        assertThat(previewFiles).containsKey(pkg + "/entity/OrderItem.java");
        assertThat(previewFiles).containsKey(pkg + "/repository/OrderItemRepository.java");
        assertThat(previewFiles).doesNotContainKey(pkg + "/service/OrderItemService.java");
        assertThat(previewFiles).doesNotContainKey(pkg + "/controller/OrderItemController.java");

        // OrderService omits deleted `delete`, keeps customized `create` + custom `cancelOrder`
        String orderService = previewFiles.get(pkg + "/service/OrderService.java");
        String orderServiceImpl = previewFiles.get(pkg + "/service/impl/OrderServiceImpl.java");
        String orderController = previewFiles.get(pkg + "/controller/OrderController.java");
        assertThat(orderService).isNotNull().contains("cancelOrder(").doesNotContain("void delete(");
        assertThat(orderServiceImpl).isNotNull()
                .contains("productRepository.findById(")
                .contains("BusinessException(HttpStatus.CONFLICT")
                .contains("orderStatusStateMachine.canTransition(")
                .doesNotContain("Map<String, Object> ctx");
        assertThat(orderController).isNotNull()
                .contains("@PostMapping(\"/{id}/cancel\")")
                .doesNotContain("@DeleteMapping");

        // Standalone CheckoutService calls peer OrderService
        String checkoutImpl = previewFiles.get(pkg + "/service/impl/CheckoutServiceImpl.java");
        assertThat(checkoutImpl).isNotNull().contains("orderService.create(");
        assertThat(previewFiles).containsKey(pkg + "/service/statemachine/OrderStatusStateMachine.java");
        assertThat(previewFiles).containsKey(pkg + "/exception/BusinessException.java");

        // 2. POST /api/scaffold/generate ZIP must contain the exact same file paths 1:1 as preview/all
        MvcResult zipRes = mockMvc.perform(post("/api/scaffold/generate")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(FRONTEND_SERVICE_PAYLOAD_JSON))
                .andExpect(status().isOk())
                .andReturn();

        Set<String> zipPaths = new LinkedHashSet<>();
        try (ZipInputStream zis = new ZipInputStream(new ByteArrayInputStream(zipRes.getResponse().getContentAsByteArray()))) {
            ZipEntry entry;
            while ((entry = zis.getNextEntry()) != null) {
                if (!entry.isDirectory()) {
                    zipPaths.add(entry.getName());
                }
            }
        }

        assertThat(zipPaths).containsExactlyInAnyOrderElementsOf(previewFiles.keySet());
    }
}
