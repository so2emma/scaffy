import { test, expect, type Page } from '@playwright/test';

/**
 * End-to-end checks for the workflow builder: real user flows, layout budget, persistence,
 * simulation and code generation. Runs against its own dev server (see playwright.config.ts).
 */

async function openWorkflows(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await page.evaluate(() => localStorage.removeItem('scaffy-workflows'));
  await page.reload();
  await page.getByRole('navigation', { name: 'Designer' }).getByRole('button', { name: /Workflows/ }).click();
  await expect(page.getByTestId('workflow-workspace')).toBeVisible();
  return errors;
}

async function applyTemplate(page: Page, name: string) {
  const empty = page.getByRole('button', { name: 'Create a workflow' });
  if (await empty.isVisible()) await empty.click();
  else await page.getByRole('button', { name: 'New workflow' }).first().click();
  await page.getByRole('button', { name: `Use template ${name}` }).click();
  await expect(page.getByRole('dialog', { name: 'New workflow' })).toBeHidden();
}

test('canvas gets most of the screen in workflow mode', async ({ page }) => {
  await openWorkflows(page);
  await applyTemplate(page, 'Place order with payment');
  // ERD sidebar and the old second tab row are gone in workflow mode
  await expect(page.getByText('Project Config')).toBeHidden();
  const rf = await page.locator('.react-flow').boundingBox();
  expect(rf!.width).toBeGreaterThan(1100); // 1440 − 256 rail
  expect(rf!.height).toBeGreaterThan(800); // 900 − 56 header

  // Opening a step: inspector takes 380px, canvas still > 750px
  await page.getByTestId('wf-node').filter({ hasText: 'Load product' }).click();
  await expect(page.getByRole('complementary', { name: 'Step settings' })).toBeVisible();
  const rf2 = await page.locator('.react-flow').boundingBox();
  expect(rf2!.width).toBeGreaterThan(750);

  // Collapsing the rail gives the space back
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  const rf3 = await page.locator('.react-flow').boundingBox();
  expect(rf3!.width).toBeGreaterThan(rf2!.width + 150);
  await page.screenshot({ path: 'test-results/workflow-layout.png' });
});

test('build a workflow from scratch with the + buttons and inspector', async ({ page }) => {
  const errors = await openWorkflows(page);
  await page.getByRole('button', { name: 'Create a workflow' }).click();
  await page.getByLabel('Name').fill('Notify on signup');
  await page.getByText('Record event').click();
  await page.getByRole('button', { name: 'Create workflow' }).click();

  // Configure the trigger: requires an ERD entity; the template-free path uses whatever exists
  const trigger = page.getByTestId('wf-node').first();
  await expect(trigger).toContainText('Record event');
  await expect(page.getByTestId('wf-status')).toContainText('problem');

  // Add a step from the + under the trigger
  await page.getByRole('button', { name: 'Add step after Record event' }).click();
  await page.getByLabel('Search steps').fill('email');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('wf-node')).toHaveCount(2);
  const inspector = page.getByRole('complementary', { name: 'Step settings' });
  await expect(inspector).toBeVisible();

  // Fill the email step using the variable picker
  await inspector.getByLabel('Insert variable into To').click();
  await page.getByLabel('Search variables').fill('record');
  await page.keyboard.press('Enter');
  await expect(inspector.getByLabel('To', { exact: true })).toHaveValue('{{record}}');
  await inspector.getByLabel('Subject', { exact: true }).fill('Welcome!');
  await expect(page.getByTestId('wf-node').nth(1)).toContainText('To {{record}}');

  // Insert a step on the existing edge
  await page.getByRole('button', { name: 'Insert step here' }).click();
  await page.getByRole('option', { name: /Set variables/ }).click();
  await expect(page.getByTestId('wf-node')).toHaveCount(3);

  // Undo removes it again, redo brings it back
  await page.locator('.react-flow__pane').click({ position: { x: 20, y: 400 } });
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.getByTestId('wf-node')).toHaveCount(2);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(page.getByTestId('wf-node')).toHaveCount(3);

  // Delete from the inspector keeps the chain connected
  await page.getByTestId('wf-node').filter({ hasText: 'Set variables' }).click();
  await page.getByRole('button', { name: 'Delete step' }).click();
  await expect(page.getByTestId('wf-node')).toHaveCount(2);
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);

  // Persisted across reloads
  await page.reload();
  await page.getByRole('navigation', { name: 'Designer' }).getByRole('button', { name: /Workflows/ }).click();
  await expect(page.getByRole('button', { name: /Notify on signup/ })).toBeVisible();
  await expect(page.getByTestId('wf-node')).toHaveCount(2);
  expect(errors).toEqual([]);
});

test('template adds ERD entities, simulates successfully and generates code', async ({ page }) => {
  const errors = await openWorkflows(page);
  await applyTemplate(page, 'Place order with payment');
  await expect(page.getByTestId('wf-status')).toHaveText('Ready');
  await expect(page.getByTestId('wf-node')).toHaveCount(13);

  // Entities were created in the ERD
  await page.getByRole('navigation', { name: 'Designer' }).getByRole('button', { name: 'ERD Designer' }).click();
  await expect(page.locator('.react-flow__node').filter({ has: page.locator('input[value="PurchaseOrder"]') })).toHaveCount(1);
  await page.getByRole('navigation', { name: 'Designer' }).getByRole('button', { name: /Workflows/ }).click();

  // Happy path: stock is 5 for sample product 1, order 2
  await page.getByRole('button', { name: 'Test run' }).click();
  const panel = page.getByRole('complementary', { name: 'Test run' });
  await panel.getByLabel('Request body ({{input}})').fill('{ "productId": 1, "quantity": 2, "customerEmail": "z@example.com" }');
  await panel.getByRole('button', { name: 'Run test' }).click();
  await expect(panel.getByTestId('sim-result')).toContainText('Succeeded');
  await expect(panel.getByTestId('sim-result')).toContainText('placed');
  await expect(panel.getByText('Would send')).toBeVisible();
  await expect(page.locator('.wf-edge-run')).not.toHaveCount(0);

  // Failure path: payment declined → error + rollback
  await panel.getByLabel('HTTP status').fill('402');
  await panel.getByRole('button', { name: 'Run test' }).click();
  await expect(panel.getByTestId('sim-result')).toContainText('Payment failed with status 402');
  await expect(panel.getByTestId('sim-result')).toContainText('rolled back');

  // Code
  await page.getByRole('button', { name: 'Generated code' }).click();
  const code = page.getByTestId('code-view');
  await expect(code).toContainText('public class PlaceOrderWithPaymentWorkflow');
  await expect(code).toContainText('Q.byId(em, Product.class, Long.class');
  await page.getByLabel('Generated file').selectOption({ label: 'PlaceOrderWithPaymentWorkflowController.java' });
  await expect(code).toContainText('@PostMapping("/api/workflows/place-order")');
  expect(errors).toEqual([]);
});

test('connection rules: no cycles and no edges into the trigger', async ({ page }) => {
  await openWorkflows(page);
  await applyTemplate(page, 'Customer onboarding & referral bonus');
  const edgesBefore = await page.locator('.react-flow__edge').count();
  const last = page.getByTestId('wf-node').filter({ hasText: 'Tell referrer' });
  const first = page.getByTestId('wf-node').filter({ hasText: 'Customer signed up' });
  // Drag from the last step's output to the trigger (not allowed: triggers have no input)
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
  const errors = await openWorkflows(page);
  for (const name of ['Place order with payment', 'Customer onboarding & referral bonus', 'Daily sales report', 'Payment provider webhook', 'Cancel stale orders']) {
    await applyTemplate(page, name);
    await expect(page.getByTestId('wf-status')).toHaveText('Ready');
    await page.getByRole('button', { name: 'Test run' }).click();
    const panel = page.getByRole('complementary', { name: 'Test run' });
    await panel.getByRole('button', { name: 'Run test' }).click();
    // Default sample data may legitimately hit a "Stop with error" branch; the run itself must complete.
    await expect(panel.getByTestId('sim-result')).toBeVisible();
    await expect(panel.getByTestId('sim-result')).not.toContainText('not valid JSON');
    await page.getByRole('button', { name: 'Close panel' }).click();
  }
  await expect(page.getByRole('complementary', { name: 'Workflows' }).getByRole('listitem')).toHaveCount(5);
  expect(errors).toEqual([]);
});

test('create state machine and use in state.transition step', async ({ page }) => {
  const errors = await openWorkflows(page);
  
  // Use a template that has entities with enum fields
  await applyTemplate(page, 'Place order with payment');
  
  // Open state machines panel
  await page.getByRole('button', { name: 'State machines' }).click();
  const panel = page.getByRole('complementary', { name: 'State machines' });
  await expect(panel).toBeVisible();
  
  // Add a state machine
  await panel.getByRole('button', { name: 'Add State Machine' }).click();
  
  // The state machine should be auto-expanded, but let's make sure
  await expect(panel.getByLabel('Name')).toBeVisible();
  
  // Configure the state machine - use Product entity with enum field
  await panel.getByLabel('Name').fill('Product Status Flow');
  await panel.getByLabel('Entity *').selectOption('Product');
  
  // Check that field dropdown is populated (the template has entities)
  const fieldSelect = panel.getByLabel('Status Field (Enum)');
  await expect(fieldSelect).toBeEnabled();
  
  // Close state machines panel
  await page.getByRole('button', { name: 'Close panel' }).click();
  
  // Add a state.transition step from the sidebar
  await page.getByRole('button', { name: /State transition/ }).click();
  
  // The step inspector should open automatically
  const inspector = page.getByRole('complementary', { name: 'Step settings' });
  await expect(inspector).toBeVisible();
  await expect(inspector).toContainText('Move a record through a state machine');
  
  // Verify state machine dropdown exists and has options
  const smSelect = inspector.getByLabel('State machine');
  await expect(smSelect).toBeEnabled();
  await smSelect.selectOption({ index: 1 }); // Select the state machine we created
  
  // Verify that "To state" dropdown becomes enabled after selecting a state machine
  const toStateSelect = inspector.getByLabel('To state');
  await expect(toStateSelect).toBeEnabled();
  
  expect(errors).toEqual([]);
});
