import { test, expect, type Page } from '@playwright/test';

/**
 * End-to-end checks for the Visual Service Builder: real user flows, layout budget, persistence,
 * simulation, templates, and typed Spring Boot service code generation.
 */

async function openServices(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await page.evaluate(() => localStorage.removeItem('scaffy-workflows'));
  await page.reload();
  await page.getByRole('navigation', { name: 'Designer' }).getByRole('button', { name: /Services/ }).click();
  await expect(page.getByTestId('workflow-workspace')).toBeVisible();
  return errors;
}

async function applyTemplate(page: Page, name: string) {
  const empty = page.getByRole('button', { name: 'Create Application Service' });
  if (await empty.isVisible()) await empty.click();
  else await page.getByTestId('new-service-or-op-btn').click();
  await page.getByRole('button', { name: `Use template ${name}` }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
}

test('canvas gets most of the screen in service builder mode', async ({ page }) => {
  await openServices(page);
  await applyTemplate(page, 'Place order with payment');
  await expect(page.getByText('Project Config')).toBeHidden();
  const rf = await page.locator('.react-flow').boundingBox();
  expect(rf!.width).toBeGreaterThan(1050);
  expect(rf!.height).toBeGreaterThan(780);

  // Opening a step: inspector opens cleanly, canvas still > 700px
  await page.getByTestId('wf-node').filter({ hasText: 'Load product' }).click();
  await expect(page.getByRole('complementary', { name: 'Step settings' })).toBeVisible();
  const rf2 = await page.locator('.react-flow').boundingBox();
  expect(rf2!.width).toBeGreaterThan(700);

  // Collapsing the rail gives the space back
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  const rf3 = await page.locator('.react-flow').boundingBox();
  expect(rf3!.width).toBeGreaterThan(rf2!.width + 150);
});

test('build a service operation from scratch with the + buttons and inspector', async ({ page }) => {
  const errors = await openServices(page);
  await page.getByRole('button', { name: 'Create Application Service' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Service Name').fill('NotificationService');
  await dialog.getByLabel('First Operation Name').fill('notifyOnSignup');
  await dialog.getByTestId('confirm-create-service').click();

  // Insert an email step on the edge between Entry and Return
  await page.getByRole('button', { name: 'Insert step here' }).first().click();
  await page.getByLabel('Search steps').fill('email');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('wf-node')).toHaveCount(3);
  const inspector = page.getByRole('complementary', { name: 'Step settings' });
  await expect(inspector).toBeVisible();

  // Fill the email step
  await inspector.getByRole('textbox', { name: 'To', exact: true }).fill('user@example.com');
  await inspector.getByRole('textbox', { name: 'Subject', exact: true }).fill('Welcome!');
  await expect(page.getByTestId('wf-node').filter({ hasText: 'Send email' })).toContainText('To user@example.com');

  // Insert another step on the first edge
  await page.getByRole('button', { name: 'Insert step here' }).first().click();
  await page.getByRole('option', { name: /Set variables/ }).click();
  await expect(page.getByTestId('wf-node')).toHaveCount(4);

  // Undo removes it again, redo brings it back
  await page.locator('.react-flow__pane').click({ position: { x: 20, y: 400 } });
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.getByTestId('wf-node')).toHaveCount(3);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(page.getByTestId('wf-node')).toHaveCount(4);

  // Delete from the inspector keeps the chain connected
  await page.getByTestId('wf-node').filter({ hasText: 'Set variables' }).click();
  await page.getByRole('button', { name: 'Delete step' }).click();
  await expect(page.getByTestId('wf-node')).toHaveCount(3);
  await expect(page.locator('.react-flow__edge')).toHaveCount(2);

  // Persisted across reloads
  await page.reload();
  await page.getByRole('navigation', { name: 'Designer' }).getByRole('button', { name: /Services/ }).click();
  await expect(page.getByTestId('service-op-NotificationService-notifyOnSignup')).toBeVisible();
  await expect(page.getByTestId('wf-node')).toHaveCount(3);
  expect(errors).toEqual([]);
});

test('template adds ERD entities, simulates successfully and generates typed Spring service code', async ({ page }) => {
  const errors = await openServices(page);
  await applyTemplate(page, 'Place order with payment');
  await expect(page.getByTestId('wf-status')).toHaveText('Ready');
  await expect(page.getByTestId('wf-node')).toHaveCount(13);

  // Entities were created in the ERD
  await page.getByRole('navigation', { name: 'Designer' }).getByRole('button', { name: 'ERD Designer' }).click();
  await expect(page.locator('.react-flow__node').filter({ has: page.locator('input[value="PurchaseOrder"]') })).toHaveCount(1);
  await page.getByRole('navigation', { name: 'Designer' }).getByRole('button', { name: /Services/ }).click();

  // Happy path: stock is 5 for sample product 1, order 2
  await page.getByRole('button', { name: 'Test run' }).click();
  const panel = page.getByRole('complementary', { name: 'Test run' });
  await panel.getByLabel('Request body ({{input}})').fill('{ "productId": 1, "quantity": 2, "customerEmail": "z@example.com" }');
  await panel.getByRole('button', { name: 'Run test' }).click();
  await expect(panel.getByTestId('sim-result')).toContainText('Succeeded');
  await expect(panel.getByTestId('sim-result')).toContainText('placed');
  await expect(panel.getByText('Would send')).toBeVisible();
  await expect(page.locator('.wf-edge-run')).not.toHaveCount(0);

  // Failure path: payment declined -> error + rollback
  await panel.getByLabel('HTTP status').fill('402');
  await panel.getByRole('button', { name: 'Run test' }).click();
  await expect(panel.getByTestId('sim-result')).toContainText('Payment failed with status 402');
  await expect(panel.getByTestId('sim-result')).toContainText('rolled back');

  // Typed Spring Boot Service code
  await page.getByRole('button', { name: 'Generated code' }).click();
  const code = page.getByTestId('code-view');
  await expect(code).toContainText('public class PlaceOrderWithPaymentServiceImpl implements PlaceOrderWithPaymentService');
  await expect(code).toContainText('productRepository.findById(');
  await page.getByLabel('Generated file').selectOption({ label: 'controller/PlaceOrderWithPaymentController.java' });
  await expect(code).toContainText('@PostMapping');
  expect(errors).toEqual([]);
});

test('connection rules: no cycles and no edges into the trigger', async ({ page }) => {
  await openServices(page);
  await applyTemplate(page, 'Customer onboarding & referral bonus');
  const edgesBefore = await page.locator('.react-flow__edge').count();
  const last = page.getByTestId('wf-node').filter({ hasText: 'Tell referrer' });
  const first = page.getByTestId('wf-node').filter({ hasText: 'Customer signed up' });
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await page.getByRole('button', { name: 'Tidy up layout' }).click();
  const src = last.locator('.react-flow__handle.source').first();
  await src.hover();
  await page.mouse.down();
  const fb = await first.boundingBox();
  await page.mouse.move(fb!.x + fb!.width / 2, fb!.y + 4, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator('.react-flow__edge')).toHaveCount(edgesBefore);
});

test('every template is valid and passes a test run with default sample data', async ({ page }) => {
  const errors = await openServices(page);
  for (const name of [
    'Place order with payment',
    'Customer onboarding & referral bonus',
    'Daily sales report',
    'Payment provider webhook',
    'Cancel stale orders',
  ]) {
    await applyTemplate(page, name);
    await expect(page.getByTestId('wf-status')).toHaveText('Ready');
    await page.getByRole('button', { name: 'Test run' }).click();
    const panel = page.getByRole('complementary', { name: 'Test run' });
    await panel.getByRole('button', { name: 'Run test' }).click();
    await expect(panel.getByTestId('sim-result')).toBeVisible();
    await expect(panel.getByTestId('sim-result')).not.toContainText('not valid JSON');
    await page.getByRole('button', { name: 'Close panel' }).click();
  }
  expect(errors).toEqual([]);
});

test('create state machine and use in state.transition step', async ({ page }) => {
  const errors = await openServices(page);

  await applyTemplate(page, 'Place order with payment');

  await page.getByRole('button', { name: 'State machines' }).click();
  const panel = page.getByRole('complementary', { name: 'State machines' });
  await expect(panel).toBeVisible();

  await panel.getByRole('button', { name: 'Add State Machine' }).click();
  await expect(panel.getByLabel('Name')).toBeVisible();

  await panel.getByLabel('Name').fill('Product Status Flow');
  await panel.getByLabel('Entity *').selectOption('Product');

  const fieldSelect = panel.getByLabel('Status Field (Enum)');
  await expect(fieldSelect).toBeEnabled();

  await page.getByRole('button', { name: 'Close panel' }).click();

  await page.getByRole('tab', { name: 'Add Steps' }).click();
  await page.getByRole('button', { name: /State transition/ }).click();

  const inspector = page.getByRole('complementary', { name: 'Step settings' });
  await expect(inspector).toBeVisible();
  await expect(inspector).toContainText('Move a record through a state machine');

  const smSelect = inspector.getByLabel('State machine');
  await expect(smSelect).toBeEnabled();
  await smSelect.selectOption({ index: 1 });

  const toStateSelect = inspector.getByLabel('To state');
  await expect(toStateSelect).toBeEnabled();

  expect(errors).toEqual([]);
});
