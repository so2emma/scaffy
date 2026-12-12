import { test, expect, type Page } from '@playwright/test';

import { API as BACKEND_URL } from '../src/constants/api';

async function proxyBackend(page: Page) {
  await page.route(`${BACKEND_URL}/api/**`, async (route) => {
    const req = route.request();
    const url = req.url();
    if (url.includes('/api/scaffold/preview/all')) {
      let projectFolder = 'my_project';
      try {
        const payload = JSON.parse(req.postData() || '{}');
        if (payload.projectName) {
          projectFolder = String(payload.projectName)
            .replace(/([a-z])([A-Z])/g, '$1_$2')
            .toLowerCase();
        }
      } catch {
        /* ignore */
      }
      const fallback = {
        [`${projectFolder}/pom.xml`]: '<project></project>\n',
        [`${projectFolder}/src/main/java/com/example/project/entity/Product.java`]:
          'package com.example.project.entity;\n\npublic class Product {}\n',
        [`${projectFolder}/src/main/java/com/example/project/entity/PurchaseOrder.java`]:
          'package com.example.project.entity;\n\npublic class PurchaseOrder {}\n',
        [`${projectFolder}/src/main/java/com/example/project/service/ProductService.java`]:
          'package com.example.project.service;\n\npublic interface ProductService {}\n',
        [`${projectFolder}/src/main/java/com/example/project/service/impl/ProductServiceImpl.java`]:
          'package com.example.project.service.impl;\n\npublic class ProductServiceImpl implements ProductService {}\n',
        [`${projectFolder}/src/main/java/com/example/project/controller/ProductController.java`]:
          'package com.example.project.controller;\n\npublic class ProductController {}\n',
      };
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fallback) });
    }
    if (url.includes('/api/scaffold/validate')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
}

async function openFresh(page: Page, viewport = { width: 1440, height: 900 }) {
  await page.setViewportSize(viewport);
  await proxyBackend(page);
  await page.addInitScript(() => {
    localStorage.clear();
  });
  await page.goto('/');
  await page.waitForSelector('.react-flow');
}

async function seedOrderWithSoftDeleteAndEnum(page: Page) {
  await page.getByRole('button', { name: 'Add Entity Node' }).click();
  await page.locator('.react-flow__node').first().click();

  const inspector = page.getByRole('complementary', { name: /inspector/i });
  await inspector.getByLabel('Entity Name').fill('Order');
  await inspector.getByLabel(/Soft-?Delete/i).check();

  await inspector.getByRole('button', { name: 'Add Field' }).click();
  const attrNameInputs = inspector.locator('input[aria-label^="Attribute "][aria-label$=" name"]');
  await attrNameInputs.last().fill('status');
  const typeSelects = inspector.locator('select[id$="-type"]');
  await typeSelects.last().selectOption('Enum');
  const enumInput = inspector.locator('input[id$="-enum"]').last();
  await enumInput.fill('PENDING, PAID, SHIPPED');
  await enumInput.blur();
}

test('Phase 1 & 3: single-root preview tree, step-to-code tracing, live snippet, hardened runtime, and webhook security status', async ({
  page,
}) => {
  await openFresh(page);

  await page.getByRole('navigation', { name: 'Designer' }).getByRole('button', { name: /Services/ }).click();
  await page.getByRole('button', { name: 'Create Application Service' }).click();
  await page.getByRole('button', { name: 'Use template Place order with payment' }).click();
  await expect(page.getByTestId('wf-node')).toHaveCount(13);

  // Toast appears at bottom-right
  const toastRegion = page.getByTestId('toast-region');
  const toastBox = await toastRegion.boundingBox();
  expect(toastBox).not.toBeNull();
  expect(toastBox!.y).toBeGreaterThan(400);

  // Add secret-protected webhook template too
  await page.getByTestId('new-service-or-op-btn').click();
  await page.getByRole('button', { name: 'Use template Payment provider webhook' }).click();

  // Secret-protected webhook shows Verified status (not a false alarm)
  await page.getByRole('button', { name: 'Generated code' }).click();
  const codePanel = page.getByRole('complementary', { name: 'Generated code' });
  await expect(codePanel).toContainText('Verified via X-Webhook-Secret');
  await expect(codePanel).not.toContainText('Public webhook endpoint without a secret');

  // Switch back to Place order with payment and enable Background jobs
  await page.getByTestId('service-op-PlaceOrderWithPaymentService-placeOrderWithPayment').click();
  await page.getByRole('button', { name: 'Background jobs' }).click();
  await page.getByRole('complementary', { name: 'Background jobs' }).getByRole('checkbox').check();

  // Open Generated code and click a step on canvas -> highlights step in PlaceOrderWithPaymentServiceImpl
  await page.getByRole('button', { name: 'Generated code' }).click();
  await page.getByTestId('wf-node').filter({ hasText: 'Load product' }).click();
  await expect(codePanel).toBeVisible();
  await expect(codePanel.getByTestId('code-step-trace')).toContainText('Load product');
  await expect(codePanel.getByTestId('code-view')).toContainText('productRepository.findById(');
  await expect(codePanel.getByTestId('code-view')).not.toContainText('Map<String, Object> ctx');

  // Hardened WorkflowJobService (TaskScheduler + recoverInterruptedJobs, zero Thread.sleep)
  await codePanel.getByLabel('Generated file').selectOption({ label: 'service/jobs/WorkflowJobService.java' });
  await expect(codePanel.getByTestId('code-view')).toContainText('TaskScheduler');
  await expect(codePanel.getByTestId('code-view')).toContainText('recoverInterruptedJobs');
  await expect(codePanel.getByTestId('code-view')).not.toContainText('Thread.sleep');

  // EmailService wires optional ObjectProvider<JavaMailSender>
  await codePanel.getByLabel('Generated file').selectOption({ label: 'service/support/EmailService.java' });
  await expect(codePanel.getByTestId('code-view')).toContainText('ObjectProvider<JavaMailSender>');

  // Inspect step -> verify live collapsible Java snippet + step-scoped entity summary
  await codePanel.getByRole('button', { name: 'Inspect' }).click();
  const inspector = page.getByRole('complementary', { name: 'Step settings' });
  await expect(inspector.getByTestId('step-entity-summary')).toContainText('Product');
  await expect(inspector.getByTestId('step-entity-summary')).not.toContainText('PurchaseOrder');
  await expect(inspector.getByTestId('step-java-snippet')).toContainText('productRepository');

  // ERD Designer -> synced Services & Runtime card + single-root CodePreviewDrawer
  await page.getByRole('button', { name: 'ERD Designer' }).click();
  await expect(page.getByTestId('sidebar-workflow-capabilities')).toContainText('Background jobs');
  await page.getByRole('button', { name: /Show Preview/i }).click();
  await expect(page.getByTestId('preview-workflow-count')).toContainText(/\d+ services · \d+ files/);

  await page.getByRole('group', { name: 'Explorer views' }).getByRole('button', { name: /Services/ }).click();
  const svcPaths = await page.locator('[data-filepath]').evaluateAll((els) =>
    els.map((el) => el.getAttribute('data-filepath') || ''),
  );
  expect(svcPaths.length).toBeGreaterThanOrEqual(3);
  expect(svcPaths.every((p) => p.startsWith('my_project/'))).toBe(true);
});

test('Phase 2: entity recipes, template entity mapping, reusable state machine matrix/graph, and live rename sync', async ({
  page,
}) => {
  await openFresh(page);
  await seedOrderWithSoftDeleteAndEnum(page);

  await page.getByTestId('erd-new-workflow-for-entity').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByTestId('entity-recipes-section')).toContainText('Recipes for Order');
  await expect(dialog.getByTestId('entity-recipes-section')).toContainText('Order.status lifecycle transition API');

  await dialog.getByRole('button', { name: /Use recipe Order\.status lifecycle transition API/ }).click();
  await expect(page.getByTestId('wf-status')).toHaveText('Ready');

  // Verify Generated Code uses OrderStatusStateMachine @Component
  await page.getByRole('button', { name: 'Generated code' }).click();
  const codePanel = page.getByRole('complementary', { name: 'Generated code' });
  await expect(codePanel.getByTestId('code-view')).toContainText('orderStatusStateMachine.canTransition');
  await codePanel.getByLabel('Generated file').selectOption({ label: 'service/statemachine/OrderStatusStateMachine.java' });
  await expect(codePanel.getByTestId('code-view')).toContainText('@Component');
  await expect(codePanel.getByTestId('code-view')).toContainText('public class OrderStatusStateMachine');

  // Verify StateMachinePanel displays both Matrix and Graph views
  await page.getByRole('button', { name: 'State machines' }).click();
  const smPanel = page.getByRole('complementary', { name: 'State machines' });
  await expect(smPanel.getByTestId('sm-visual-preview')).toContainText('PENDING');
  await smPanel.getByRole('button', { name: 'Graph' }).click();
  await expect(smPanel.getByRole('img', { name: /transition graph/ })).toBeVisible();

  // Optional Template Entity Mapping: map PurchaseOrder -> existing Order without duplicating entities
  await page.getByTestId('new-service-or-op-btn').click();
  const mapDialog = page.getByRole('dialog');
  await mapDialog.getByRole('button', { name: 'Map entities for Place order with payment' }).click();
  const mappingView = mapDialog.getByTestId('template-entity-mapping');
  await expect(mappingView).toBeVisible();
  await expect(mappingView.getByLabel('Map template entity PurchaseOrder')).toHaveValue('Order');
  await mappingView.getByRole('button', { name: 'Apply with mapping' }).click();
  await expect(page.getByTestId('wf-status')).toHaveText('Ready');

  // Confirm Order was reused (NO duplicate PurchaseOrder created)
  await page.getByRole('button', { name: 'ERD Designer' }).click();
  await expect(page.locator('.react-flow__node input[value="Order"]')).toHaveCount(1);
  await expect(page.locator('.react-flow__node input[value="PurchaseOrder"]')).toHaveCount(0);

  // Live ERD -> Service rename sync: rename Order -> CustomerOrder
  await page.locator('.react-flow__node').filter({ has: page.locator('input[value="Order"]') }).click();
  const erdInspector = page.getByRole('complementary', { name: /inspector/i });
  await erdInspector.getByLabel('Entity Name').fill('CustomerOrder');
  await erdInspector.getByLabel('Entity Name').blur();

  await page.getByRole('navigation', { name: 'Designer' }).getByRole('button', { name: /Services/ }).click();
  await expect(page.getByTestId('wf-status')).toHaveText('Ready');
  await page.getByRole('button', { name: 'Generated code' }).click();
  await expect(page.getByRole('complementary', { name: 'Generated code' }).getByTestId('code-view')).toContainText(
    'CustomerOrder',
  );
});

test('Phase 4: inline edge labels, top-level framework banner, and zero overflow at 560px narrow viewport', async ({
  page,
}) => {
  await openFresh(page, { width: 1440, height: 900 });
  await page.getByRole('navigation', { name: 'Designer' }).getByRole('button', { name: /Services/ }).click();
  await page.getByRole('button', { name: 'Create Application Service' }).click();
  await page.getByRole('button', { name: 'Use template Place order with payment' }).click();

  await expect(page.getByTestId('wf-edge-label').filter({ hasText: 'Yes' }).first()).toBeVisible();
  await expect(page.getByTestId('wf-edge-label').filter({ hasText: 'No' }).first()).toBeVisible();
  await expect(page.getByTestId('wf-edge-label').filter({ hasText: 'Success' }).first()).toBeVisible();
  await expect(page.getByTestId('wf-edge-label').filter({ hasText: 'Failed' }).first()).toBeVisible();

  const nameBox = await page.getByLabel('Operation name').boundingBox();
  expect(nameBox).not.toBeNull();
  expect(nameBox!.width).toBeGreaterThanOrEqual(160);

  await page.getByRole('button', { name: 'ERD Designer' }).click();
  await page.getByRole('button', { name: 'Change Framework' }).click();
  await page.getByRole('button', { name: /Express TS/ }).click();
  await page.getByRole('navigation', { name: 'Designer' }).getByRole('button', { name: /Services/ }).click();
  const banner = page.getByTestId('workflow-framework-banner');
  await expect(banner).toBeVisible();
  await banner.getByRole('button', { name: /Switch to Spring Boot/ }).click();
  await expect(banner).toBeHidden();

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

  await page.getByRole('button', { name: 'More actions' }).click();
  await expect(page.getByRole('menu', { name: 'More actions' })).toBeVisible();
});
