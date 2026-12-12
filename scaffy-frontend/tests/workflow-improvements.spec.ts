import { test, expect, type Page } from '@playwright/test';

import { API as BACKEND_URL } from '../src/constants/api';

async function proxyBackend(page: Page) {
  await page.route(`${BACKEND_URL}/api/**`, async (route) => {
    const req = route.request();
    const url = req.url();
    if (url.includes('/api/scaffold/preview/all')) {
      const fallback = {
        'my_project/src/main/java/com/example/project/entity/Order.java':
          'package com.example.project.entity;\n\npublic class Order {}\n',
        'my_project/src/main/java/com/example/project/service/OrderService.java':
          'package com.example.project.service;\n\npublic interface OrderService {}\n',
        'my_project/src/main/java/com/example/project/service/impl/OrderServiceImpl.java':
          'package com.example.project.service.impl;\n\npublic class OrderServiceImpl implements OrderService {}\n',
        'my_project/src/main/java/com/example/project/service/jobs/WorkflowJobService.java':
          'package com.example.project.service.jobs;\n\npublic class WorkflowJobService {}\n',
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
  await page.getByRole('button', { name: 'Add Entity Node' }).click();
  await page.locator('.react-flow__node').first().click();

  const inspector = page.getByRole('complementary', { name: /inspector/i });
  await inspector.getByLabel('Entity Name').fill('Order');
  await inspector.getByRole('button', { name: 'Add Field' }).click();

  const attrNameInputs = inspector.locator('input[aria-label^="Attribute "][aria-label$=" name"]');
  await attrNameInputs.last().fill('status');

  const typeSelects = inspector.locator('select[id$="-type"]');
  await typeSelects.last().selectOption('Enum');

  const enumInput = inspector.locator('input[id$="-enum"]').last();
  await enumInput.fill('PENDING, PAID, SHIPPED');
  await enumInput.blur();
}

test('ERD quick-launch, entity lifecycle event binding, enum If/else quick-pick, non-wrapping vars, and duplicate step', async ({
  page,
}) => {
  await openFresh(page);
  await seedOrderEntityInErd(page);

  await page.getByTestId('erd-new-workflow-for-entity').click();

  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Method Name').fill('onOrderUpdated');
  await dialog.getByLabel('Exposure').selectOption('entityEvent');
  await dialog.getByLabel('Trigger when record is').selectOption('updated');
  await dialog.getByTestId('confirm-add-operation').click();

  await expect(page.getByLabel('Operation name')).toHaveValue('onOrderUpdated');
  const entry = page.locator('[data-testid="wf-node"][data-kind="entry.method"]');
  await expect(entry).toContainText('On Order updated');

  // Insert an If / else step and verify Enum quick-pick works for {{record.status}}
  await page.getByRole('button', { name: 'Insert step here' }).first().click();
  await page.getByLabel('Search steps').fill('If');
  await page.getByRole('option', { name: /If \/ else/ }).click();

  const inspector = page.getByRole('complementary', { name: 'Step settings' });
  await inspector.getByRole('textbox', { name: 'Value to check' }).fill('{{record.status}}');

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

test('entity event simulator honors user-edited record fields instead of reverting to stale sample DB row', async ({
  page,
}) => {
  await openFresh(page);
  await seedOrderEntityInErd(page);

  await page.getByTestId('erd-new-workflow-for-entity').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Method Name').fill('checkOrderPaid');
  await dialog.getByLabel('Exposure').selectOption('entityEvent');
  await dialog.getByLabel('Trigger when record is').selectOption('updated');
  await dialog.getByTestId('confirm-add-operation').click();

  // Build: Entry (On Order updated) -> If {{record.status}} == PAID -> Yes: Stop OK / No: Stop Error
  await page.getByRole('button', { name: 'Insert step here' }).first().click();
  await page.getByLabel('Search steps').fill('If');
  await page.getByRole('option', { name: /If \/ else/ }).click();

  const inspector = page.getByRole('complementary', { name: 'Step settings' });
  await inspector.getByRole('textbox', { name: 'Value to check' }).fill('{{record.status}}');
  await inspector.locator('select[aria-label="Compare with"]').selectOption('PAID');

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
});

test('Place order with payment has zero branch crossings, clean toolbar, and single-click StepPicker with inspector open', async ({
  page,
}) => {
  await openFresh(page);
  await page.getByRole('navigation', { name: 'Designer' }).getByRole('button', { name: /Services/ }).click();
  await page.getByRole('button', { name: 'Create Application Service' }).click();

  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(/Adds:/).first()).toBeVisible();
  await dialog.getByRole('button', { name: 'Use template Place order with payment' }).click();
  await expect(page.getByTestId('wf-node')).toHaveCount(13);

  const toolbar = page.getByTestId('workflow-toolbar');
  const tbBox = await toolbar.boundingBox();
  const rfBox = await page.locator('.react-flow').boundingBox();
  expect(tbBox).not.toBeNull();
  expect(rfBox).not.toBeNull();
  expect(tbBox!.y + tbBox!.height).toBeLessThanOrEqual(rfBox!.y + 1);
  const tbOverflow = await toolbar.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
  expect(tbOverflow).toBe(false);

  const branchOrderOk = await page.evaluate(() => {
    const raw = localStorage.getItem('scaffy-workflows');
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    const wf = parsed.state.workflows.find((w: { id: string }) => w.id === parsed.state.activeId);
    if (!wf) return false;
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

  await page.getByTestId('erd-customize-service').click();
  await page.getByTestId('service-op-OrderService-update').click();

  await page.getByRole('button', { name: 'State machines' }).click();
  const panel = page.getByRole('complementary', { name: 'State machines' });
  await panel.getByRole('button', { name: 'Add State Machine' }).click();
  await panel.getByLabel('Name').fill('Order Lifecycle');
  await panel.getByLabel('Entity *').selectOption('Order');
  await panel.getByLabel('Status Field (Enum)').selectOption('status');

  await panel.getByRole('button', { name: 'Add Transition' }).click();
  await expect(panel.getByLabel('From state')).toHaveValue('PENDING');
  await expect(panel.getByLabel('To state')).toHaveValue('PAID');
  await expect(panel.getByTestId('sm-visual-preview')).toContainText('PENDING');
  await expect(panel.getByTestId('sm-visual-preview')).toContainText('SHIPPED');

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
  await page.getByRole('navigation', { name: 'Designer' }).getByRole('button', { name: /Services/ }).click();
  await page.getByRole('button', { name: 'Create Application Service' }).click();
  await page.getByRole('button', { name: 'Use template Place order with payment' }).click();

  await page.getByRole('button', { name: 'Background jobs' }).click();
  const bgPanel = page.getByRole('complementary', { name: 'Background jobs' });
  await bgPanel.getByRole('checkbox').check();
  await bgPanel.getByLabel('Max Retries').fill('5');

  await page.getByRole('button', { name: 'Generated code' }).click();
  const codePanel = page.getByRole('complementary', { name: 'Generated code' });

  await expect(codePanel.getByTestId('workflow-integration-summary')).toContainText('@Transactional');
  await expect(codePanel.getByTestId('workflow-integration-summary')).toContainText('Async Job');
  await expect(codePanel.getByTestId('code-active-path')).toContainText(
    'src/main/java/com/example/project/service/impl/PlaceOrderWithPaymentServiceImpl.java',
  );

  // Hardened WorkflowJobService uses TaskScheduler + recoverInterruptedJobs (zero Thread.sleep)
  await codePanel.getByLabel('Generated file').selectOption({ label: 'service/jobs/WorkflowJobService.java' });
  await expect(codePanel.getByTestId('code-view')).toContainText('TaskScheduler');
  await expect(codePanel.getByTestId('code-view')).toContainText('recoverInterruptedJobs');
  await expect(codePanel.getByTestId('code-view')).not.toContainText('Thread.sleep');

  // Switch back to ERD Designer -> open Code Preview drawer -> confirm Services tab lists unified files
  await page.getByRole('button', { name: 'ERD Designer' }).click();
  await page.getByRole('button', { name: /Show Preview/i }).click();
  await expect(page.getByTestId('preview-workflow-count')).toBeVisible();
  await page.getByRole('group', { name: 'Explorer views' }).getByRole('button', { name: /Services/ }).click();
  await expect(page.locator('[data-filepath$="WorkflowJobService.java"]')).toBeVisible();

  // Switch framework to Express -> verify non-Spring Boot CodePanel message & one-click switch back
  await page.getByRole('button', { name: 'Change Framework' }).click();
  await page.getByRole('button', { name: /Express TS/ }).click();
  await page.getByRole('navigation', { name: 'Designer' }).getByRole('button', { name: /Services/ }).click();
  const expressCodePanel = page.getByRole('complementary', { name: 'Generated code' });
  await expect(expressCodePanel).toContainText('Spring Boot only');
  await expressCodePanel.getByRole('button', { name: /Switch target framework to Spring Boot/ }).click();
  await expect(expressCodePanel.getByTestId('code-view')).toBeVisible();
});
