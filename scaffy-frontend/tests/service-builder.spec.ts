import { test, expect, type Page } from '@playwright/test';

import { API as BACKEND_URL } from '../src/constants/api';

/** Mock backend endpoints while capturing the exact DiagramDto.services payload sent by the frontend. */
async function mockBackend(page: Page, capturedPreviewPayloads: Record<string, unknown>[] = []) {
  await page.route(`${BACKEND_URL}/api/**`, async (route) => {
    const req = route.request();
    const url = req.url();
    if (url.includes('/api/scaffold/preview/all')) {
      let projectFolder = 'my_project';
      try {
        const payload = JSON.parse(req.postData() || '{}') as Record<string, unknown>;
        capturedPreviewPayloads.push(payload);
        if (payload.projectName) {
          projectFolder = String(payload.projectName)
            .replace(/([a-z])([A-Z])/g, '$1_$2')
            .toLowerCase();
        }
      } catch {
        /* ignore */
      }
      const files: Record<string, string> = {
        [`${projectFolder}/pom.xml`]: '<project></project>\n',
        [`${projectFolder}/src/main/java/com/example/project/entity/Order.java`]:
          'package com.example.project.entity;\n\npublic class Order {}\n',
        [`${projectFolder}/src/main/java/com/example/project/repository/OrderRepository.java`]:
          'package com.example.project.repository;\n\npublic interface OrderRepository {}\n',
        [`${projectFolder}/src/main/java/com/example/project/service/OrderService.java`]:
          'package com.example.project.service;\n\npublic interface OrderService {}\n',
        [`${projectFolder}/src/main/java/com/example/project/service/impl/OrderServiceImpl.java`]:
          'package com.example.project.service.impl;\n\npublic class OrderServiceImpl implements OrderService {}\n',
        [`${projectFolder}/src/main/java/com/example/project/controller/OrderController.java`]:
          'package com.example.project.controller;\n\npublic class OrderController {}\n',
        [`${projectFolder}/src/main/java/com/example/project/service/CheckoutService.java`]:
          'package com.example.project.service;\n\npublic interface CheckoutService {}\n',
      };
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(files) });
    }
    if (url.includes('/api/scaffold/validate')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
}

async function openFresh(
  page: Page,
  capturedPayloads: Record<string, unknown>[] = [],
  viewport = { width: 1440, height: 900 },
) {
  await page.setViewportSize(viewport);
  await mockBackend(page, capturedPayloads);
  await page.addInitScript(() => {
    localStorage.clear();
  });
  await page.goto('/');
  await page.waitForSelector('.react-flow');
}

async function addEntity(
  page: Page,
  name: string,
  fields: { name: string; type: string; enumValues?: string }[],
  softDelete = false,
) {
  await page.getByRole('button', { name: 'Add Entity Node' }).click();
  await page.locator('.react-flow__node').last().click();

  const inspector = page.getByRole('complementary', { name: /inspector/i });
  await inspector.getByLabel('Entity Name').fill(name);
  await inspector.getByLabel('Entity Name').blur();

  if (softDelete) {
    await inspector.getByLabel(/Soft-?Delete/i).check();
  }

  for (const field of fields) {
    await inspector.getByRole('button', { name: 'Add Field' }).click();
    const attrNameInputs = inspector.locator('input[aria-label^="Attribute "][aria-label$=" name"]');
    await attrNameInputs.last().fill(field.name);
    const typeSelects = inspector.locator('select[id$="-type"]');
    await typeSelects.last().selectOption(field.type);
    if (field.type === 'Enum' && field.enumValues) {
      const enumInput = inspector.locator('input[id$="-enum"]').last();
      await enumInput.fill(field.enumValues);
      await enumInput.blur();
    }
  }
}

test('auto-scaffolded Entity Services: CRUD operations, delete/restore, disable/enable, and ERD Inspector card', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await openFresh(page);
  await addEntity(page, 'Product', [
    { name: 'name', type: 'String' },
    { name: 'stock', type: 'Integer' },
  ]);
  await addEntity(
    page,
    'Order',
    [
      { name: 'productId', type: 'Long' },
      { name: 'quantity', type: 'Integer' },
      { name: 'status', type: 'Enum', enumValues: 'PENDING, PAID, CANCELLED' },
    ],
    true,
  );

  // ERD EntityInspectorPanel shows OrderService card with Customize Service CTA
  const inspector = page.getByRole('complementary', { name: /inspector/i });
  await expect(inspector).toContainText('OrderService');
  await expect(inspector.getByTestId('erd-customize-service')).toBeVisible();

  // Launch Services workspace straight into OrderService
  await inspector.getByTestId('erd-customize-service').click();
  await expect(page.getByTestId('workflow-workspace')).toBeVisible();

  // Both ProductService and OrderService appear with all 5 CRUD operations
  const orderGroup = page.getByTestId('service-group-OrderService');
  const productGroup = page.getByTestId('service-group-ProductService');
  await expect(orderGroup).toBeVisible();
  await expect(productGroup).toBeVisible();
  for (const role of ['getAll', 'getById', 'create', 'update', 'delete']) {
    await expect(page.getByTestId(`service-op-OrderService-${role}`)).toBeVisible();
  }
  await expect(orderGroup.locator('[aria-label$="problems"]')).toHaveCount(0);

  // Delete OrderService.delete -> verify omitted from generated Service & Controller + restore chip appears
  const deleteRow = page.getByTestId('service-op-OrderService-delete');
  await deleteRow.hover();
  await orderGroup.getByRole('button', { name: 'Delete delete' }).click();
  await orderGroup.getByRole('button', { name: 'Confirm delete delete' }).click();
  await expect(page.getByTestId('service-op-OrderService-delete')).toHaveCount(0);
  await expect(page.getByTestId('restore-crud-OrderService-delete')).toBeVisible();

  // Open CodePanel -> verify OrderService & OrderController omit delete
  await page.getByRole('button', { name: 'Generated code' }).click();
  const codePanel = page.getByRole('complementary', { name: 'Generated code' });
  await expect(codePanel.getByTestId('code-view')).not.toContainText('void delete(');
  await codePanel.getByLabel('Generated file').selectOption({ label: 'controller/OrderController.java' });
  await expect(codePanel.getByTestId('code-view')).not.toContainText('@DeleteMapping');

  // Restore delete with 1 click -> reappears in tree, ServiceImpl, and Controller
  await page.getByTestId('restore-crud-OrderService-delete').click();
  await expect(page.getByTestId('service-op-OrderService-delete')).toBeVisible();
  await expect(codePanel.getByTestId('code-view')).toContainText('public void delete(Long id)');
  await codePanel.getByLabel('Generated file').selectOption({ label: 'controller/OrderController.java' });
  await expect(codePanel.getByTestId('code-view')).toContainText('@DeleteMapping');

  // Disable ProductService -> shows Off badge while keeping Product in ERD; then re-enable
  await productGroup.getByRole('button', { name: 'Disable ProductService' }).click();
  await productGroup.getByRole('button', { name: 'Disable', exact: true }).click();
  await expect(productGroup).toContainText('Off');

  await page.getByRole('navigation', { name: 'Designer' }).getByRole('button', { name: 'ERD Designer' }).click();
  await expect(page.locator('.react-flow__node input[value="Product"]')).toHaveCount(1);

  await page.getByRole('navigation', { name: 'Designer' }).getByRole('button', { name: /Services/ }).click();
  const disabledProductGroup = page.getByTestId('service-group-ProductService');
  await disabledProductGroup.locator('summary').click();
  await disabledProductGroup.getByRole('button', { name: 'Enable' }).click();
  await expect(page.getByTestId('service-op-ProductService-create')).toBeVisible();

  expect(errors).toEqual([]);
});

test('customize CRUD flow: typed Java codegen, step-to-code tracing, live snippet, simulation, and Reset default', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await openFresh(page);
  await addEntity(page, 'Order', [
    { name: 'total', type: 'BigDecimal' },
    { name: 'status', type: 'Enum', enumValues: 'PENDING, PAID, CANCELLED' },
  ]);

  await page.getByTestId('erd-customize-service').click();
  await page.getByTestId('service-op-OrderService-create').click();
  await expect(page.getByTestId('wf-status')).toHaveText('Ready');

  // Insert a "Set variables" step on the first edge -> marks create as customized
  await page.getByRole('button', { name: 'Insert step here' }).first().click();
  await page.getByRole('option', { name: /Set variables/ }).click();
  await expect(page.getByTestId('reset-crud-default-btn')).toBeVisible();

  // Fill the variable assignment so flow stays Ready
  const stepInspector = page.getByRole('complementary', { name: 'Step settings' });
  await stepInspector.getByLabel('Variable name').fill('auditTag');
  await stepInspector.getByRole('textbox', { name: 'Value', exact: true }).fill('web-checkout');

  // Collapsible live Java snippet updates inside StepInspector
  await expect(stepInspector.getByTestId('step-java-snippet')).toContainText('auditTag');

  // Open CodePanel -> clean typed OrderServiceImpl with zero Map<String, Object> ctx
  await page.getByRole('button', { name: 'Generated code' }).click();
  const codePanel = page.getByRole('complementary', { name: 'Generated code' });
  await expect(codePanel.getByTestId('code-active-path')).toContainText('service/impl/OrderServiceImpl.java');
  await expect(codePanel.getByTestId('code-view')).toContainText('public class OrderServiceImpl implements OrderService');
  await expect(codePanel.getByTestId('code-view')).toContainText('orderRepository.save(');
  await expect(codePanel.getByTestId('code-view')).toContainText('var auditTag = "web-checkout";');
  await expect(codePanel.getByTestId('code-view')).not.toContainText('Map<String, Object> ctx');

  // Click Save step on canvas while CodePanel is open -> step-to-code trace highlights exact lines
  await page.getByTestId('wf-node').filter({ hasText: 'Save Order' }).click();
  await expect(codePanel).toBeVisible();
  await expect(codePanel.getByTestId('code-step-trace')).toContainText('Save Order');
  await expect(codePanel.getByTestId('code-step-trace')).toContainText('create()');

  // Run TestPanel simulation on customized create() -> succeeds cleanly
  await page.getByRole('button', { name: 'Test run' }).click();
  const testPanel = page.getByRole('complementary', { name: 'Test run' });
  await testPanel.getByRole('button', { name: 'Run test' }).click();
  await expect(testPanel.getByTestId('sim-result')).toContainText('Succeeded');

  // Reset default brings create() back to untouched CRUD
  await page.getByTestId('reset-crud-default-btn').click();
  await page.getByRole('button', { name: 'Confirm reset' }).click();
  await expect(page.getByTestId('reset-crud-default-btn')).toHaveCount(0);

  expect(errors).toEqual([]);
});

test('custom REST method, State Machine bean, standalone CheckoutService calling OrderService, and unified Preview Drawer', async ({
  page,
}) => {
  const errors: string[] = [];
  const capturedPayloads: Record<string, unknown>[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await openFresh(page, capturedPayloads);
  await addEntity(page, 'Order', [
    { name: 'amount', type: 'BigDecimal' },
    { name: 'status', type: 'Enum', enumValues: 'PENDING, PAID, CANCELLED' },
  ]);

  await page.getByTestId('erd-customize-service').click();

  // 1. Add custom REST method `cancelOrder` to OrderService
  await page.getByTestId('service-group-OrderService').getByRole('button', { name: 'Add method to OrderService' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Method Name').fill('cancelOrder');
  await dialog.getByTestId('confirm-add-operation').click();
  await expect(page.getByTestId('service-op-OrderService-cancelOrder')).toBeVisible();

  // 2. Define reusable OrderStatusStateMachine and verify Matrix + Graph views + @Component codegen
  await page.getByRole('button', { name: 'State machines' }).click();
  const smPanel = page.getByRole('complementary', { name: 'State machines' });
  await smPanel.getByRole('button', { name: 'Add State Machine' }).click();
  await smPanel.getByLabel('Name').fill('Order Status');
  await smPanel.getByLabel('Entity *').selectOption('Order');
  await smPanel.getByLabel('Status Field (Enum)').selectOption('status');
  await smPanel.getByRole('button', { name: 'Add Transition' }).click();
  await expect(smPanel.getByTestId('sm-visual-preview')).toContainText('PENDING');
  await smPanel.getByRole('button', { name: 'Graph' }).click();
  await expect(smPanel.getByRole('img', { name: /transition graph/ })).toBeVisible();

  // 3. Create standalone Application Service `CheckoutService`
  await page.getByTestId('new-service-or-op-btn').click();
  const svcDialog = page.getByRole('dialog');
  await svcDialog.getByRole('tab', { name: 'New Service' }).click();
  await svcDialog.getByLabel('Service Name').fill('CheckoutService');
  await svcDialog.getByLabel('First Operation Name').fill('placeOrder');
  await svcDialog.getByTestId('confirm-create-service').click();
  await expect(page.getByTestId('service-group-CheckoutService')).toBeVisible();
  await expect(page.getByTestId('service-op-CheckoutService-placeOrder')).toBeVisible();

  // Wire a `Call service` step targeting OrderService.create
  await page.getByRole('button', { name: 'Insert step here' }).first().click();
  await page.getByLabel('Search steps').fill('Call service');
  await page.getByRole('option', { name: /Call service/ }).click();
  const inspector = page.getByRole('complementary', { name: 'Step settings' });
  await inspector.getByLabel('Target Service').selectOption({ label: 'OrderService (Entity)' });
  await inspector.getByLabel('Target Method').selectOption({ label: 'create(dto) → OrderResponseDto' });

  // Open CodePanel -> CheckoutServiceImpl injects OrderService and calls orderService.create(...)
  await page.getByRole('button', { name: 'Generated code' }).click();
  const codePanel = page.getByRole('complementary', { name: 'Generated code' });
  await expect(codePanel.getByTestId('code-view')).toContainText('private final OrderService orderService;');
  await expect(codePanel.getByTestId('code-view')).toContainText('orderService.create(');

  // Switch file scope to All and verify OrderStatusStateMachine.java is emitted
  await codePanel.getByRole('button', { name: 'All' }).click();
  await codePanel.getByLabel('Generated file').selectOption({ label: 'service/statemachine/OrderStatusStateMachine.java' });
  await expect(codePanel.getByTestId('code-view')).toContainText('public class OrderStatusStateMachine');

  // 4. Verify ERD CodePreviewDrawer sends unified `services` + `stateMachines` payload and shows Services tab cleanly
  await page.getByRole('navigation', { name: 'Designer' }).getByRole('button', { name: 'ERD Designer' }).click();
  await page.getByRole('button', { name: /Show Preview/i }).click();
  await expect(page.getByTestId('preview-workflow-count')).toContainText(/2 services · \d+ files/);

  // Confirm the latest POST /api/scaffold/preview/all payload includes both services and stateMachines
  const latest = capturedPayloads[capturedPayloads.length - 1];
  expect(Array.isArray(latest?.services)).toBe(true);
  expect((latest.services as { name: string }[]).map((s) => s.name)).toEqual(
    expect.arrayContaining(['OrderService', 'CheckoutService']),
  );
  expect(Array.isArray(latest?.stateMachines)).toBe(true);

  // Click Services explorer tab -> single root `my_project/` paths, zero detached `src/`
  await page.getByRole('group', { name: 'Explorer views' }).getByRole('button', { name: /Services/ }).click();
  const paths = await page.locator('[data-filepath]').evaluateAll((els) =>
    els.map((el) => el.getAttribute('data-filepath') || ''),
  );
  expect(paths.length).toBeGreaterThanOrEqual(4);
  expect(paths.every((p) => p.startsWith('my_project/'))).toBe(true);

  expect(errors).toEqual([]);
});

test('responsive layout, framework banner, and visual inspection across Dark, Light, and 560px narrow viewports', async ({
  page,
}, testInfo) => {
  await openFresh(page, [], { width: 1440, height: 900 });
  await addEntity(page, 'Product', [
    { name: 'name', type: 'String' },
    { name: 'stock', type: 'Integer' },
  ]);
  await addEntity(page, 'Order', [
    { name: 'productId', type: 'Long' },
    { name: 'status', type: 'Enum', enumValues: 'PENDING, PAID' },
  ]);

  await page.getByTestId('erd-customize-service').click();
  await page.getByTestId('service-op-OrderService-create').click();
  await page.getByRole('button', { name: 'Generated code' }).click();
  await page.waitForTimeout(250);
  await page.screenshot({ path: testInfo.outputPath('services-1440-dark-code.png') });

  // Switch to light mode & open StepInspector
  await page.getByRole('button', { name: 'Toggle theme' }).click();
  await page.getByTestId('wf-node').first().click();
  await page.getByRole('button', { name: 'Inspect' }).click();
  await page.waitForTimeout(250);
  await page.screenshot({ path: testInfo.outputPath('services-1440-light-inspector.png') });

  // Switch to Express -> verify top-level non-blocking framework banner & 1-click switch back
  await page.getByRole('navigation', { name: 'Designer' }).getByRole('button', { name: 'ERD Designer' }).click();
  await page.getByRole('button', { name: 'Change Framework' }).click();
  await page.getByRole('button', { name: /Express TS/ }).click();
  await page.getByRole('navigation', { name: 'Designer' }).getByRole('button', { name: /Services/ }).click();
  const banner = page.getByTestId('workflow-framework-banner');
  await expect(banner).toBeVisible();
  await banner.getByRole('button', { name: /Switch to Spring Boot/ }).click();
  await expect(banner).toBeHidden();

  // 1024x768 light mode with customized CRUD + problem: zero toolbar overlap between left and right clusters
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.getByRole('tab', { name: 'Add Steps' }).click();
  await page.getByRole('button', { name: 'Find records' }).click();
  await page.getByRole('button', { name: 'Close panel' }).click();
  await page.waitForTimeout(200);
  const toolbarOverflow1024 = await page
    .getByTestId('workflow-toolbar')
    .evaluate((el) => el.scrollWidth > el.clientWidth + 1);
  expect(toolbarOverflow1024).toBe(false);
  const statusBox = await page.getByTestId('wf-status').boundingBox();
  const statesBox = await page.getByRole('button', { name: 'State machines' }).boundingBox();
  expect(statusBox).not.toBeNull();
  expect(statesBox).not.toBeNull();
  expect(statusBox!.x + statusBox!.width).toBeLessThanOrEqual(statesBox!.x);
  await page.screenshot({ path: testInfo.outputPath('services-1024-light-toolbar.png') });

  // Narrow viewport 560x800: zero horizontal overflow in header and toolbar
  await page.setViewportSize({ width: 560, height: 800 });
  await page.waitForTimeout(250);
  const headerOverflow = await page
    .getByTestId('app-header')
    .evaluate((el) => el.scrollWidth > el.clientWidth + 1);
  expect(headerOverflow).toBe(false);
  const toolbarOverflow = await page
    .getByTestId('workflow-toolbar')
    .evaluate((el) => el.scrollWidth > el.clientWidth + 1);
  expect(toolbarOverflow).toBe(false);
  await page.screenshot({ path: testInfo.outputPath('services-560-narrow.png') });
});
