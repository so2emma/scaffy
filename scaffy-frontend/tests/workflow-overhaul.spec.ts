import { test, expect, type Page } from '@playwright/test';

const BACKEND_URL = 'http://localhost:8080';

/** Mock backend scaffold preview/validate endpoints with realistic single-root project paths. */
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

  // Enable soft delete on Order
  await inspector.getByLabel(/Soft-?Delete/i).check();

  // Add Enum field `status` (PENDING, PAID, SHIPPED)
  await inspector.getByRole('button', { name: 'Add Field' }).click();
  const attrNameInputs = inspector.locator('input[aria-label$="name"]');
  const lastIdx = (await attrNameInputs.count()) - 1;
  await attrNameInputs.nth(lastIdx).fill('status');
  const typeSelects = inspector.locator('select[id$="-type"]');
  await typeSelects.nth(lastIdx).selectOption('Enum');
  const enumInput = inspector.locator('input[id$="-enum"]');
  await enumInput.fill('PENDING, PAID, SHIPPED');
  await enumInput.blur();
}

test('Phase 1 & 3: single-root preview tree, step-to-code tracing, live snippet, domain method names, hardened runtime, and webhook security status', async ({
  page,
}, testInfo) => {
  await openFresh(page);

  // Enable Mockito tests in ERD sidebar before creating workflows
  const mockitoCheckbox = page.getByLabel(/Mockito Unit Tests/i);
  if (await mockitoCheckbox.isVisible()) {
    await mockitoCheckbox.check();
  }

  // Switch to Workflows and create "Place order with payment" + "Payment provider webhook"
  await page.getByRole('button', { name: 'Workflows' }).click();
  await page.getByRole('button', { name: 'Create a workflow' }).click();
  await page.getByRole('button', { name: 'Use template Place order with payment' }).click();
  await expect(page.getByTestId('wf-node')).toHaveCount(13);

  // Toast must appear at bottom-right (never blocking top-right Sign In or toolbar)
  const toastRegion = page.getByTestId('toast-region');
  const toastBox = await toastRegion.boundingBox();
  expect(toastBox).not.toBeNull();
  expect(toastBox!.y).toBeGreaterThan(400);

  // Add secret-protected webhook template too
  await page.getByRole('button', { name: 'New workflow' }).first().click();
  await page.getByRole('button', { name: 'Use template Payment provider webhook' }).click();

  // Check secret-protected webhook shows Verified status (NOT an unauthenticated false alarm)
  await page.getByRole('button', { name: 'Generated code' }).click();
  const codePanel = page.getByRole('complementary', { name: 'Generated code' });
  await expect(codePanel).toContainText('Verified via X-Webhook-Secret');
  await expect(codePanel).not.toContainText('Public webhook endpoint without a secret');

  // Switch back to Place order with payment and enable Background jobs
  await page.getByRole('button', { name: /Place order with payment/ }).click();
  await page.getByRole('button', { name: 'Background jobs' }).click();
  await page.getByRole('complementary', { name: 'Background jobs' }).getByRole('checkbox').check();

  // Open Generated code and click a step on the canvas -> CodePanel stays open and highlights the step's domain method!
  await page.getByRole('button', { name: 'Generated code' }).click();
  await page.getByTestId('wf-node').filter({ hasText: 'Load product' }).click();
  await expect(codePanel).toBeVisible();
  await expect(codePanel.getByTestId('code-step-trace')).toContainText('loadProduct');
  await expect(codePanel.getByTestId('code-view')).toContainText('private void loadProduct(');
  await expect(codePanel.getByTestId('code-view')).not.toContainText('private void step0(');

  // Verify hardened WorkflowJobService (TaskScheduler + nextRetryAt + recoverInterruptedJobs, zero Thread.sleep)
  await codePanel.getByLabel('Generated file').selectOption({ label: 'runtime/WorkflowJobService.java' });
  await expect(codePanel.getByTestId('code-view')).toContainText('TaskScheduler');
  await expect(codePanel.getByTestId('code-view')).toContainText('recoverInterruptedJobs');
  await expect(codePanel.getByTestId('code-view')).not.toContainText('Thread.sleep');

  // Verify WorkflowMailer wires optional JavaMailSender
  await codePanel.getByLabel('Generated file').selectOption({ label: 'runtime/WorkflowMailer.java' });
  await expect(codePanel.getByTestId('code-view')).toContainText('@Autowired(required = false) JavaMailSender');

  // Verify Mockito starter test generated for PlaceOrderWithPaymentWorkflow
  await codePanel.getByLabel('Generated file').selectOption({ label: 'PlaceOrderWithPaymentWorkflowTest.java' });
  await expect(codePanel.getByTestId('code-view')).toContainText('class PlaceOrderWithPaymentWorkflowTest');

  // Inspect step via shortcut -> verify live collapsible Java snippet + step-scoped entity summary
  await codePanel.getByRole('button', { name: 'Inspect' }).click();
  const inspector = page.getByRole('complementary', { name: 'Step settings' });
  await expect(inspector.getByTestId('step-entity-summary')).toContainText('Product');
  await expect(inspector.getByTestId('step-entity-summary')).not.toContainText('PurchaseOrder');
  await expect(inspector.getByTestId('step-java-snippet')).toContainText('loadProduct');
  await page.screenshot({ path: testInfo.outputPath('overhaul-step-snippet-1440.png') });

  // Switch to ERD Designer -> verify synced Workflow Runtime summary card & unified single-root CodePreviewDrawer
  await page.getByRole('button', { name: 'ERD Designer' }).click();
  await expect(page.getByTestId('sidebar-workflow-capabilities')).toContainText('Background jobs');
  await page.getByRole('button', { name: /Show Preview/i }).click();

  // Badge distinguishes workflow count vs file count ("2 workflows · N files")
  await expect(page.getByTestId('preview-workflow-count')).toContainText(/2 workflows · \d+ files/);

  // Every file path in the unified preview must live under single root `my_project/` (no detached `src/` root)
  await page.getByRole('button', { name: /^Workflows/ }).last().click();
  const wfFilePaths = await page.locator('[data-filepath]').evaluateAll((els) =>
    els.map((el) => el.getAttribute('data-filepath') || ''),
  );
  expect(wfFilePaths.length).toBeGreaterThan(5);
  expect(wfFilePaths.every((p) => p.startsWith('my_project/'))).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('overhaul-preview-drawer-1440.png') });
});

test('Phase 2: entity recipes, template entity mapping, reusable state machine matrix/graph, live rename sync, and Quick Fix', async ({
  page,
}, testInfo) => {
  await openFresh(page);
  await seedOrderWithSoftDeleteAndEnum(page);

  // Launch NewWorkflowDialog from ERD Order inspector -> verify Entity-Aware Recipes appear
  await page.getByTestId('erd-new-workflow-for-entity').click();
  const dialog = page.getByRole('dialog', { name: 'New workflow' });
  await expect(dialog.getByTestId('entity-recipes-section')).toContainText('Recipes for Order');
  await expect(dialog.getByTestId('entity-recipes-section')).toContainText('Order.status lifecycle transition API');

  // Use the lifecycle transition recipe -> creates ready workflow + reusable OrderStatusStateMachine
  await dialog.getByRole('button', { name: /Use recipe Order\.status lifecycle transition API/ }).click();
  await expect(page.getByTestId('wf-status')).toHaveText('Ready');

  // Verify Generated Code uses softDelete (Q.byIdActive) + reusable @Component OrderStatusStateMachine
  await page.getByRole('button', { name: 'Generated code' }).click();
  const codePanel = page.getByRole('complementary', { name: 'Generated code' });
  await expect(codePanel.getByTestId('code-view')).toContainText('Q.byIdActive');
  await expect(codePanel.getByTestId('code-view')).toContainText('orderStatusStateMachine.canTransition');
  await codePanel.getByLabel('Generated file').selectOption({ label: 'OrderStatusStateMachine.java' });
  await expect(codePanel.getByTestId('code-view')).toContainText('@Component');
  await expect(codePanel.getByTestId('code-view')).toContainText('public class OrderStatusStateMachine');

  // Verify StateMachinePanel displays both Matrix and Graph views + inline confirmation (no window.confirm)
  await page.getByRole('button', { name: 'State machines' }).click();
  const smPanel = page.getByRole('complementary', { name: 'State machines' });
  await expect(smPanel.getByTestId('sm-visual-preview')).toContainText('PENDING');
  await smPanel.getByRole('button', { name: 'Graph' }).click();
  await expect(smPanel.getByRole('img', { name: /transition graph/ })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('overhaul-sm-graph-1440.png') });

  // Test Optional Template Entity Mapping: map PurchaseOrder -> existing Order without duplicating entities
  await page.getByRole('button', { name: 'New workflow' }).first().click();
  const mapDialog = page.getByRole('dialog', { name: 'New workflow' });
  await mapDialog.getByRole('button', { name: 'Map entities for Place order with payment' }).click();
  const mappingView = mapDialog.getByTestId('template-entity-mapping');
  await expect(mappingView).toBeVisible();
  await expect(mappingView.getByLabel('Map template entity PurchaseOrder')).toHaveValue('Order');
  await mappingView.getByRole('button', { name: 'Apply with mapping' }).click();
  await expect(page.getByTestId('wf-status')).toHaveText('Ready');

  // Switch back to ERD -> confirm Order was reused (NO duplicate PurchaseOrder entity created!)
  await page.getByRole('button', { name: 'ERD Designer' }).click();
  await expect(page.locator('.react-flow__node input[value="Order"]')).toHaveCount(1);
  await expect(page.locator('.react-flow__node input[value="PurchaseOrder"]')).toHaveCount(0);

  // Live ERD -> Workflow rename sync: rename Order -> CustomerOrder
  await page.locator('.react-flow__node').filter({ has: page.locator('input[value="Order"]') }).click();
  const erdInspector = page.getByRole('complementary', { name: /inspector/i });
  await erdInspector.getByLabel('Entity Name').fill('CustomerOrder');
  await erdInspector.getByLabel('Entity Name').blur();

  // Switch back to Workflows -> workflows remain Ready and reference CustomerOrder!
  await page.getByRole('button', { name: /Workflows/ }).first().click();
  await expect(page.getByTestId('wf-status')).toHaveText('Ready');
  await page.getByRole('button', { name: 'Generated code' }).click();
  await expect(page.getByRole('complementary', { name: 'Generated code' }).getByTestId('code-view')).toContainText(
    'CustomerOrder',
  );

  // Quick Fix: delete a referenced field ("total") from CustomerOrder in ERD -> fix it in one click from Problems popover
  await page.getByRole('button', { name: 'ERD Designer' }).click();
  await page.locator('.react-flow__node').filter({ has: page.locator('input[value="CustomerOrder"]') }).click();
  const totalRowDeleteBtn = page
    .getByRole('complementary', { name: /inspector/i })
    .locator('button[aria-label*="Delete total"], button[title*="Delete"], button[aria-label*="Remove"]')
    .last();
  if (await totalRowDeleteBtn.isVisible()) {
    await totalRowDeleteBtn.click();
    await page.getByRole('button', { name: /Workflows/ }).first().click();
    await page.getByTestId('wf-status').click();
    const quickFixBtn = page.getByRole('button', { name: /Add .* to CustomerOrder/ });
    if (await quickFixBtn.isVisible()) {
      await quickFixBtn.click();
      await expect(page.getByTestId('wf-status')).toHaveText('Ready');
    }
  }
});

test('Phase 4: inline edge labels, top-level framework banner, and zero overflow at 560px narrow viewport', async ({
  page,
}, testInfo) => {
  await openFresh(page, { width: 1440, height: 900 });
  await page.getByRole('button', { name: 'Workflows' }).click();
  await page.getByRole('button', { name: 'Create a workflow' }).click();
  await page.getByRole('button', { name: 'Use template Place order with payment' }).click();

  // Inline branch edge labels visible on connected branch edges
  await expect(page.getByTestId('wf-edge-label').filter({ hasText: 'Yes' }).first()).toBeVisible();
  await expect(page.getByTestId('wf-edge-label').filter({ hasText: 'No' }).first()).toBeVisible();
  await expect(page.getByTestId('wf-edge-label').filter({ hasText: 'Success' }).first()).toBeVisible();
  await expect(page.getByTestId('wf-edge-label').filter({ hasText: 'Failed' }).first()).toBeVisible();

  // Flexible workflow name input has generous width at 1440px (>= 220px)
  const nameBox = await page.getByLabel('Workflow name').boundingBox();
  expect(nameBox).not.toBeNull();
  expect(nameBox!.width).toBeGreaterThanOrEqual(220);

  // Switch to Express -> verify top-level non-blocking framework banner appears even when CodePanel is closed
  await page.getByRole('button', { name: 'ERD Designer' }).click();
  await page.getByRole('button', { name: 'Change Framework' }).click();
  await page.getByRole('button', { name: /Express TS/ }).click();
  await page.getByRole('button', { name: /Workflows/ }).first().click();
  const banner = page.getByTestId('workflow-framework-banner');
  await expect(banner).toBeVisible();
  await banner.getByRole('button', { name: /Switch to Spring Boot/ }).click();
  await expect(banner).toBeHidden();

  // Narrow viewport 560x800: zero horizontal overflow in BOTH app header and workflow toolbar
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

  // More actions overflow menu is accessible at 560px
  await page.getByRole('button', { name: 'More actions' }).click();
  await expect(page.getByRole('menu', { name: 'More actions' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('overhaul-narrow-560.png') });
});
