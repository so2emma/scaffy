import { test, expect, type Page } from '@playwright/test';

const BACKEND_URL = 'http://localhost:8080';

/** Proxy backend scaffold preview/validate calls to avoid cross-origin 403 from localhost:3100. */
async function proxyBackend(page: Page) {
  await page.route(`${BACKEND_URL}/api/**`, async (route) => {
    const req = route.request();
    const url = req.url();
    if (url.includes('/api/scaffold/preview/all')) {
      // Try real backend first; fall back to realistic Spring Boot entity stub if backend is offline.
      try {
        const res = await fetch(url, {
          method: req.method(),
          headers: { 'content-type': 'application/json' },
          body: req.postData() ?? undefined,
        });
        if (res.ok) {
          const body = await res.text();
          return route.fulfill({ status: 200, contentType: 'application/json', body });
        }
      } catch {
        /* fallback below */
      }
      const fallback = {
        'src/main/java/com/example/project/entity/Order.java':
          'package com.example.project.entity;\n\npublic class Order {}\n',
        'src/main/java/com/example/project/entity/Product.java':
          'package com.example.project.entity;\n\npublic class Product {}\n',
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

async function seedOrderEntityInErd(page: Page) {
  // Add an entity via sidebar, rename it Order, and add an Enum field `status` (PENDING, PAID, SHIPPED)
  await page.getByRole('button', { name: 'Add Entity Node' }).click();
  await page.locator('.react-flow__node').first().click();

  const inspector = page.getByRole('complementary', { name: /inspector/i });
  await inspector.getByLabel('Entity Name').fill('Order');
  await inspector.getByRole('button', { name: 'Add Field' }).click();

  // Configure the newly added attribute as Enum status: PENDING, PAID, SHIPPED
  const attrNameInputs = inspector.locator('input[aria-label$="name"]');
  const lastIdx = (await attrNameInputs.count()) - 1;
  await attrNameInputs.nth(lastIdx).fill('status');

  const typeSelects = inspector.locator('select[id$="-type"]');
  await typeSelects.nth(lastIdx).selectOption('Enum');

  const enumInput = inspector.locator('input[id$="-enum"]');
  await enumInput.fill('PENDING, PAID, SHIPPED');
  await enumInput.blur();
}

test('ERD quick-launch, direct Record trigger binding, enum If/else quick-pick, non-wrapping vars, and duplicate step', async ({
  page,
}) => {
  await openFresh(page);
  await seedOrderEntityInErd(page);

  // Launch workflow directly from ERD EntityInspectorPanel
  await page.getByTestId('erd-new-workflow-for-entity').click();

  const dialog = page.getByRole('dialog', { name: 'New workflow' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Target entity')).toHaveValue('Order');

  // Switch lifecycle event to updated and submit with blank name -> auto-suggests "On Order updated"
  await dialog.getByLabel('Event', { exact: true }).selectOption('updated');
  await dialog.getByRole('button', { name: 'Create workflow' }).click();

  await expect(page.getByLabel('Workflow name')).toHaveValue('On Order updated');
  const trigger = page.locator('[data-testid="wf-node"][data-kind="trigger.entity"]');
  await expect(trigger).toContainText('Order');
  await expect(trigger).toContainText('updated');

  // Add an If / else step and verify Enum quick-pick works for {{record.status}}
  await page.getByRole('button', { name: 'Add step after Record event' }).click();
  await page.getByLabel('Search steps').fill('If');
  await page.getByRole('option', { name: /If \/ else/ }).click();

  const inspector = page.getByRole('complementary', { name: 'Step settings' });
  await inspector.getByRole('textbox', { name: 'Value to check' }).fill('{{record.status}}');

  // "Compare with" should become an Enum <select> containing PENDING, PAID, SHIPPED
  const compareSelect = inspector.locator('select[aria-label="Compare with"]');
  await expect(compareSelect).toBeVisible();
  await compareSelect.selectOption('PAID');
  await expect(compareSelect).toHaveValue('PAID');

  // Open Variables available here -> verify {{now-1d}} does not wrap across lines
  await inspector.getByText(/Variables available here/).click();
  const nowToken = inspector.locator('code', { hasText: '{{now-1d}}' });
  await expect(nowToken).toBeVisible();
  const tokenBox = await nowToken.boundingBox();
  expect(tokenBox).not.toBeNull();
  expect(tokenBox!.height).toBeLessThanOrEqual(24);

  // Duplicate step works cleanly
  const beforeCount = await page.getByTestId('wf-node').count();
  await inspector.getByRole('button', { name: 'Duplicate step' }).click();
  await expect(page.getByTestId('wf-node')).toHaveCount(beforeCount + 1);
});

test('entity trigger simulator honors user-edited record fields instead of reverting to stale sample DB row', async ({
  page,
}) => {
  await openFresh(page);
  await seedOrderEntityInErd(page);

  await page.getByTestId('erd-new-workflow-for-entity').click();
  const dialog = page.getByRole('dialog', { name: 'New workflow' });
  await dialog.getByLabel('Event', { exact: true }).selectOption('updated');
  await dialog.getByRole('button', { name: 'Create workflow' }).click();

  // Build: Record event (Order updated) -> If {{record.status}} == PAID -> Yes: Stop OK ("Paid ok") / No: Stop Error ("Not paid")
  await page.getByRole('button', { name: 'Add step after Record event' }).click();
  await page.getByLabel('Search steps').fill('If');
  await page.getByRole('option', { name: /If \/ else/ }).click();

  const inspector = page.getByRole('complementary', { name: 'Step settings' });
  await inspector.getByRole('textbox', { name: 'Value to check' }).fill('{{record.status}}');
  await inspector.locator('select[aria-label="Compare with"]').selectOption('PAID');

  // Wire Yes branch -> Stop (Success)
  await page.getByRole('button', { name: /Add step after If \/ else \(Yes\)/ }).click();
  await page.getByLabel('Search steps').fill('Stop');
  await page.getByRole('option', { name: /^Stop/ }).click();
  await inspector.getByRole('textbox', { name: 'Message' }).fill('Paid branch reached');

  // Wire No branch -> Stop (Error)
  await page.getByRole('button', { name: /Add step after If \/ else \(No\)/ }).click();
  await page.getByLabel('Search steps').fill('Stop');
  await page.getByRole('option', { name: /^Stop/ }).click();
  await inspector.getByLabel('Outcome').selectOption('error');
  await inspector.getByRole('textbox', { name: 'Message' }).fill('Still pending');

  // Open Test run: default row 0 has status "PENDING". Edit record JSON to "PAID" and run!
  await page.getByRole('button', { name: 'Test run' }).click();
  const testPanel = page.getByRole('complementary', { name: 'Test run' });
  const recordField = testPanel.locator('#t-record');
  const raw = await recordField.inputValue();
  const parsed = JSON.parse(raw);
  expect(parsed.status).toBe('PENDING');
  parsed.status = 'PAID';
  await recordField.fill(JSON.stringify(parsed, null, 2));

  await testPanel.getByRole('button', { name: 'Run test' }).click();
  await expect(testPanel.getByTestId('sim-result')).toContainText('Succeeded');
  await expect(testPanel.getByTestId('sim-result')).toContainText('Paid branch reached');
});

test('Place order with payment has zero branch crossings, clean toolbar, and single-click StepPicker with inspector open', async ({
  page,
}) => {
  await openFresh(page);
  await page.getByRole('button', { name: 'Workflows' }).click();
  await page.getByRole('button', { name: 'Create a workflow' }).click();

  const dialog = page.getByRole('dialog', { name: 'New workflow' });
  await expect(dialog.getByText(/Adds entities:/).first()).toBeVisible();
  await dialog.getByRole('button', { name: 'Use template Place order with payment' }).click();
  await expect(page.getByTestId('wf-node')).toHaveCount(13);

  // Verify full-width toolbar sits cleanly above React Flow canvas with no overflow
  const toolbar = page.getByTestId('workflow-toolbar');
  const tbBox = await toolbar.boundingBox();
  const rfBox = await page.locator('.react-flow').boundingBox();
  expect(tbBox).not.toBeNull();
  expect(rfBox).not.toBeNull();
  expect(tbBox!.y + tbBox!.height).toBeLessThanOrEqual(rfBox!.y + 1);
  const tbOverflow = await toolbar.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
  expect(tbOverflow).toBe(false);

  // Verify non-crossing branch layout: for every multi-output parent, left branch child X < right branch child X
  const branchOrderOk = await page.evaluate(() => {
    const raw = localStorage.getItem('scaffy-workflows');
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    const wf = parsed.state.workflows[0];
    const byId = new Map<string, { position: { x: number; y: number }; data: { kind: string } }>(
      wf.nodes.map((n: { id: string; position: { x: number; y: number }; data: { kind: string } }) => [n.id, n]),
    );
    const pairs: [string, string][] = [
      ['true', 'false'],
      ['ok', 'failed'],
      ['each', 'done'],
    ];
    let checked = 0;
    for (const n of wf.nodes) {
      for (const [leftH, rightH] of pairs) {
        const leftEdge = wf.edges.find(
          (e: { source: string; sourceHandle: string }) => e.source === n.id && e.sourceHandle === leftH,
        );
        const rightEdge = wf.edges.find(
          (e: { source: string; sourceHandle: string }) => e.source === n.id && e.sourceHandle === rightH,
        );
        if (leftEdge && rightEdge) {
          checked++;
          const lx = byId.get(leftEdge.target)!.position.x;
          const rx = byId.get(rightEdge.target)!.position.x;
          if (!(lx < rx)) return false;
        }
      }
    }
    return checked >= 2;
  });
  expect(branchOrderOk).toBe(true);

  // Open StepInspector by clicking a node, then single-click an edge "+" button -> StepPicker opens on first click
  await page.locator('[data-testid="wf-node"]').first().click();
  await expect(page.getByRole('complementary', { name: 'Step settings' })).toBeVisible();

  await page.getByRole('button', { name: 'Insert step here' }).first().click();
  const picker = page.getByRole('dialog', { name: 'Add a step' });
  await expect(picker).toBeVisible();
  const pickerBox = await picker.boundingBox();
  expect(pickerBox).not.toBeNull();
  expect(pickerBox!.x).toBeGreaterThanOrEqual(0);
  expect(pickerBox!.y).toBeGreaterThanOrEqual(0);
  expect(pickerBox!.x + pickerBox!.width).toBeLessThanOrEqual(1440);
  expect(pickerBox!.y + pickerBox!.height).toBeLessThanOrEqual(900);
});

test('StateMachinePanel defaults non-self-loop transition, highlights unreachable state, and enforces via one-click step', async ({
  page,
}) => {
  await openFresh(page);
  await seedOrderEntityInErd(page);

  await page.getByTestId('erd-new-workflow-for-entity').click();
  await page.getByRole('dialog', { name: 'New workflow' }).getByRole('button', { name: 'Create workflow' }).click();

  await page.getByRole('button', { name: 'State machines' }).click();
  const panel = page.getByRole('complementary', { name: 'State machines' });
  await panel.getByRole('button', { name: 'Add State Machine' }).click();
  await panel.getByLabel('Name').fill('Order Lifecycle');
  await panel.getByLabel('Entity *').selectOption('Order');
  await panel.getByLabel('Status Field (Enum)').selectOption('status');

  // Click Add Transition -> must default to PENDING -> PAID (NOT PENDING -> PENDING)
  await panel.getByRole('button', { name: 'Add Transition' }).click();
  await expect(panel.getByLabel('From state')).toHaveValue('PENDING');
  await expect(panel.getByLabel('To state')).toHaveValue('PAID');
  await expect(panel.getByTestId('sm-visual-preview')).toContainText('PENDING');
  await expect(panel.getByTestId('sm-visual-preview')).toContainText('SHIPPED');

  // Enforcement badge starts unenforced; clicking "Add step" creates a pre-configured state.transition step
  await expect(panel).toContainText('Not enforced by any step yet');
  await panel.getByRole('button', { name: 'Add step' }).click();
  await expect(page.getByRole('complementary', { name: 'Step settings' })).toBeVisible();

  await page.getByRole('button', { name: 'State machines' }).click();
  await expect(page.getByRole('complementary', { name: 'State machines' })).toContainText(
    'Enforced by 1 transition step',
  );
});

test('Background job codegen, unified ERD CodePreviewDrawer, and non-Spring Boot CodePanel handling', async ({
  page,
}) => {
  await openFresh(page);
  await page.getByRole('button', { name: 'Workflows' }).click();
  await page.getByRole('button', { name: 'Create a workflow' }).click();
  await page.getByRole('button', { name: 'Use template Place order with payment' }).click();

  // Enable background job execution with 5 retries
  await page.getByRole('button', { name: 'Background jobs' }).click();
  const bgPanel = page.getByRole('complementary', { name: 'Background jobs' });
  await bgPanel.getByRole('checkbox').check();
  await bgPanel.getByLabel('Max Retries').fill('5');

  // Inspect generated code in upgraded CodePanel
  await page.getByRole('button', { name: 'Generated code' }).click();
  const codePanel = page.getByRole('complementary', { name: 'Generated code' });

  await expect(codePanel.getByTestId('workflow-integration-summary')).toContainText('POST /api/workflows/place-order');
  await expect(codePanel.getByTestId('workflow-integration-summary')).toContainText('@Transactional');
  await expect(codePanel.getByTestId('workflow-integration-summary')).toContainText('WorkflowJobService');
  await expect(codePanel.getByTestId('workflow-integration-summary')).toContainText('5 retries');
  await expect(codePanel.getByTestId('code-active-path')).toContainText(
    'src/main/java/com/example/project/workflow/PlaceOrderWithPaymentWorkflow.java',
  );

  // Controller must enqueue via WorkflowJobService and return 202 Accepted
  await codePanel.getByLabel('Generated file').selectOption({ label: 'PlaceOrderWithPaymentWorkflowController.java' });
  await expect(codePanel.getByTestId('code-view')).toContainText('jobService.enqueue');
  await expect(codePanel.getByTestId('code-view')).toContainText('jobService.executeAsync');
  await expect(codePanel.getByTestId('code-view')).toContainText('WorkflowResponses.accepted(jobId)');

  // WorkflowJobService must use WorkflowResult.failed(...) — NOT broken WorkflowResult.ok(false, ...)
  await codePanel.getByLabel('Generated file').selectOption({ label: 'runtime/WorkflowJobService.java' });
  await expect(codePanel.getByTestId('code-view')).toContainText('WorkflowResult.failed(e.getMessage())');
  await expect(codePanel.getByTestId('code-view')).not.toContainText('WorkflowResult.ok(false');

  // WorkflowJobController must expose POST /{id}/retry
  await codePanel.getByLabel('Generated file').selectOption({ label: 'runtime/WorkflowJobController.java' });
  await expect(codePanel.getByTestId('code-view')).toContainText('@PostMapping("/{id}/retry")');

  // StateMachineTransition.java must NOT be emitted since no state machine exists
  const optionLabels = await codePanel.getByLabel('Generated file').locator('option').allTextContents();
  expect(optionLabels.some((t) => t.includes('StateMachineTransition.java'))).toBe(false);

  // Switch back to ERD Designer -> open Code Preview drawer -> confirm workflow files are unified into preview!
  await page.getByRole('button', { name: 'ERD Designer' }).click();
  await page.getByRole('button', { name: /Show Preview/i }).click();
  await expect(page.getByTestId('preview-workflow-count')).toBeVisible();
  await page.getByRole('button', { name: /^Workflows/ }).last().click();
  await expect(
    page.locator('[data-filepath$="PlaceOrderWithPaymentWorkflow.java"]'),
  ).toBeVisible();
  await expect(page.locator('[data-filepath$="WorkflowJobService.java"]')).toBeVisible();

  // Switch framework to Express -> verify non-Spring Boot CodePanel message & one-click switch back
  await page.getByRole('button', { name: 'Change Framework' }).click();
  await page.getByText('Express', { exact: false }).first().click();
  await page.getByRole('button', { name: /Workflows/ }).first().click();
  // CodePanel stays open across tab switch and immediately reflects non-Spring Boot status
  const expressCodePanel = page.getByRole('complementary', { name: 'Generated code' });
  await expect(expressCodePanel).toContainText('Spring Boot only');
  await expect(expressCodePanel).not.toContainText('included in the project download');
  await expressCodePanel.getByRole('button', { name: /Switch target framework to Spring Boot/ }).click();
  await expect(expressCodePanel.getByTestId('code-view')).toBeVisible();
});

test('responsive viewports (1440x900, 1024x768, 768x900) in light and dark mode have zero clipping/overlap', async ({
  page,
}, testInfo) => {
  await openFresh(page, { width: 1440, height: 900 });
  await page.getByRole('button', { name: 'Workflows' }).click();
  await page.getByRole('button', { name: 'Create a workflow' }).click();
  await page.getByRole('button', { name: 'Use template Place order with payment' }).click();

  // 1440x900 default theme (with CodePanel open)
  await page.getByRole('button', { name: 'Generated code' }).click();
  await page.waitForTimeout(250);
  await page.screenshot({ path: testInfo.outputPath('wf-1440-dark-code.png') });

  // Toggle theme at 1440x900 (canvas + StepInspector)
  await page.getByRole('button', { name: 'Toggle theme' }).click();
  await page.locator('[data-testid="wf-node"]').nth(2).click();
  await page.waitForTimeout(250);
  await page.screenshot({ path: testInfo.outputPath('wf-1440-light-inspector.png') });

  // 1024x768 light mode
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.getByRole('button', { name: 'Close panel' }).click();
  await page.waitForTimeout(200);
  const tb1024 = await page.getByTestId('workflow-toolbar').evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
  expect(tb1024).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('wf-1024-light.png') });

  // 768x900 dark mode: toolbar must not overflow, MiniMap must be hidden so it doesn't cover nodes
  await page.getByRole('button', { name: 'Toggle theme' }).click();
  await page.setViewportSize({ width: 768, height: 900 });
  await page.waitForTimeout(200);
  const tb768 = await page.getByTestId('workflow-toolbar').evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
  expect(tb768).toBe(true);
  await expect(page.locator('.react-flow__minimap')).toBeHidden();
  await page.screenshot({ path: testInfo.outputPath('wf-768-dark.png') });
});
