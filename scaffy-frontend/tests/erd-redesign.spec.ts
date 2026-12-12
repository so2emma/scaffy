import { test, expect, Page } from '@playwright/test';

import { API as BACKEND_URL } from '../src/constants/api';

/**
 * Proxies frontend -> localhost:8080 calls through Playwright's Node HTTP client
 * so tests running on port 3100 hit the live local backend without CORS rejections.
 */
async function proxyBackendApi(page: Page) {
  await page.route(`${BACKEND_URL}/api/**`, async (route) => {
    const req = route.request();
    try {
      const headers: Record<string, string> = {};
      const contentType = req.headers()['content-type'];
      if (contentType) headers['content-type'] = contentType;

      const res = await fetch(req.url(), {
        method: req.method(),
        headers,
        body: req.method() === 'GET' || req.method() === 'HEAD' ? undefined : req.postData() ?? undefined,
      });
      const body = await res.text();
      await route.fulfill({
        status: res.status,
        contentType: res.headers.get('content-type') || 'application/json',
        body,
      });
    } catch {
      await route.abort();
    }
  });
}

function boxesOverlap(
  a: { left: number; right: number; top: number; bottom: number },
  b: { left: number; right: number; top: number; bottom: number },
  tolerance = 1,
) {
  return !(
    a.right <= b.left + tolerance ||
    a.left >= b.right - tolerance ||
    a.bottom <= b.top + tolerance ||
    a.top >= b.bottom - tolerance
  );
}

test.describe('ERD Designer Redesign Verification', () => {
  test.beforeEach(async ({ page }) => {
    await proxyBackendApi(page);
    await page.goto('/');
    await page.waitForLoadState('networkidle');
  });

  test('loads 12-entity E-Commerce template with zero overlapping nodes, crow-foot markers, and clean routing in dark and light modes', async ({
    page,
  }) => {
    // Open Template Gallery and load E-Commerce template
    await page.getByRole('button', { name: /Browse Templates/i }).click();
    const ecommerceCard = page.locator('button', { hasText: /E-Commerce/i }).first();
    await expect(ecommerceCard).toBeVisible({ timeout: 8000 });
    await ecommerceCard.click();

    // Wait for all 12 entity cards and 13 relationships
    const nodes = page.locator('.react-flow__node');
    await expect(nodes).toHaveCount(12, { timeout: 10000 });
    const edges = page.locator('.react-flow__edge');
    await expect(edges).toHaveCount(13, { timeout: 10000 });

    // Trigger Layout + Fit View using real measured dimensions
    const toolbar = page.getByTestId('canvas-toolbar');
    await toolbar.getByRole('button', { name: 'Layout', exact: true }).click();
    await page.waitForTimeout(400);
    await toolbar.getByRole('button', { name: 'Fit View' }).click();
    await page.waitForTimeout(400);

    // 1. Verify ZERO overlapping entity cards across all 12 nodes
    const nodeBoxes = await nodes.evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return {
          name: el.querySelector('[data-entity-name]')?.getAttribute('data-entity-name') ?? '',
          left: r.left,
          right: r.right,
          top: r.top,
          bottom: r.bottom,
          width: r.width,
          height: r.height,
        };
      }),
    );

    const overlaps: string[] = [];
    for (let i = 0; i < nodeBoxes.length; i++) {
      for (let j = i + 1; j < nodeBoxes.length; j++) {
        if (boxesOverlap(nodeBoxes[i], nodeBoxes[j])) {
          overlaps.push(`${nodeBoxes[i].name} <-> ${nodeBoxes[j].name}`);
        }
      }
    }
    expect(overlaps, `Expected zero overlapping cards, found: ${overlaps.join(', ')}`).toEqual([]);

    // 2. Verify orthogonal routing and Crow's Foot SVG markers on every edge
    const edgeInfo = await page.locator('.react-flow__edge path.react-flow__edge-path').evaluateAll((paths) =>
      paths.map((p) => ({
        markerStart: p.getAttribute('marker-start'),
        markerEnd: p.getAttribute('marker-end'),
        d: p.getAttribute('d') || '',
      })),
    );
    expect(edgeInfo.length).toBe(13);
    for (const info of edgeInfo) {
      expect(info.markerStart).toMatch(/^url\(#erd-dark-.*-(one|many)-(mandatory|optional)\)$/);
      expect(info.markerEnd).toMatch(/^url\(#erd-dark-.*-(one|many)-(mandatory|optional)\)$/);
      expect(info.d.length).toBeGreaterThan(10);
    }

    // Verify routing attribute is orthogonal by default, and toggling to Curved works
    await expect(page.locator('[data-edge-routing="orthogonal"]').first()).toBeVisible();
    await toolbar.getByRole('button', { name: /Curved/i }).click();
    await expect(page.locator('[data-edge-routing="curved"]').first()).toBeVisible();
    await toolbar.getByRole('button', { name: /Orthogonal/i }).click();
    await expect(page.locator('[data-edge-routing="orthogonal"]').first()).toBeVisible();

    // Save dark-mode E-Commerce screenshot for visual review
    await page.screenshot({ path: 'test-results/erd-verify-ecommerce-dark.png', fullPage: true });

    // Test Top-to-Bottom layout direction -> still zero overlaps
    await toolbar.getByRole('button', { name: 'Top to bottom layout' }).click();
    await page.waitForTimeout(450);
    const tbBoxes = await nodes.evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      }),
    );
    for (let i = 0; i < tbBoxes.length; i++) {
      for (let j = i + 1; j < tbBoxes.length; j++) {
        expect(boxesOverlap(tbBoxes[i], tbBoxes[j])).toBe(false);
      }
    }

    // Switch back to LR and switch to Light mode
    await toolbar.getByRole('button', { name: 'Left to right layout' }).click();
    await page.waitForTimeout(400);
    await page.getByRole('button', { name: 'Toggle theme' }).click();
    await page.waitForTimeout(300);

    // Verify light-mode markers updated cleanly
    const lightMarker = await page
      .locator('.react-flow__edge path.react-flow__edge-path')
      .first()
      .getAttribute('marker-end');
    expect(lightMarker).toMatch(/^url\(#erd-light-/);

    // Save light-mode E-Commerce screenshot
    await page.screenshot({ path: 'test-results/erd-verify-ecommerce-light.png', fullPage: true });

    // Toggle Compact overview mode and capture screenshot
    await toolbar.getByRole('button', { name: /Compact/i }).click();
    await page.waitForTimeout(250);
    await toolbar.getByRole('button', { name: 'Layout', exact: true }).click();
    await page.waitForTimeout(400);
    await page.screenshot({ path: 'test-results/erd-verify-ecommerce-compact-light.png', fullPage: true });
  });

  test('supports smooth text selection without node drag, comma-separated enum typing, numeric Min/Max, and input-local Ctrl+Z', async ({
    page,
  }) => {
    await page.getByRole('button', { name: 'Add Entity Node' }).click();
    const node = page.locator('.react-flow__node').first();
    await expect(node).toBeVisible();

    // 1. Click & drag inside EntityName input must select text WITHOUT moving the node
    const nameInput = node.getByLabel('Entity name');
    await expect(nameInput).toHaveValue('NewEntity');
    const beforeNodeBox = await node.boundingBox();
    const inputBox = await nameInput.boundingBox();
    expect(beforeNodeBox).toBeTruthy();
    expect(inputBox).toBeTruthy();

    await page.mouse.move(inputBox!.x + 8, inputBox!.y + inputBox!.height / 2);
    await page.mouse.down();
    await page.mouse.move(inputBox!.x + 80, inputBox!.y + inputBox!.height / 2, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(150);

    const afterNodeBox = await node.boundingBox();
    expect(Math.abs(afterNodeBox!.x - beforeNodeBox!.x)).toBeLessThan(2);
    expect(Math.abs(afterNodeBox!.y - beforeNodeBox!.y)).toBeLessThan(2);

    // 2. Add a String field, type long field name, test Min/Max rejects 'e'/'E'/'-'
    await node.getByRole('button', { name: 'Add Attribute' }).click();
    const secondAttrInput = node.getByLabel('Attribute 2 name');
    await secondAttrInput.click();
    await secondAttrInput.fill('shippingConfirmationTimestamp');
    await expect(secondAttrInput).toHaveValue('shippingConfirmationTimestamp');

    // Open Validation Settings for second attribute
    await node.getByLabel('Validation settings for shippingConfirmationTimestamp').click();
    const minInput = node.getByLabel('Minimum length for shippingConfirmationTimestamp');
    const maxInput = node.getByLabel('Maximum length for shippingConfirmationTimestamp');
    await expect(minInput).toBeVisible();

    await minInput.click();
    await minInput.pressSequentially('eE-12a5');
    await expect(minInput).toHaveValue('125');

    await maxInput.click();
    await maxInput.pressSequentially('2E55');
    await expect(maxInput).toHaveValue('255');

    // 3. Add an Enum field and type comma-separated values mid-keystroke without stripping commas/spaces
    await node.getByRole('button', { name: 'Add Attribute' }).click();
    const thirdAttrSelect = node.getByLabel('Attribute field2 type');
    await thirdAttrSelect.selectOption('Enum');

    const enumInput = node.getByLabel('Enum values for field2');
    await expect(enumInput).toBeVisible();
    await enumInput.click();
    await enumInput.fill('');
    await enumInput.pressSequentially('PENDING, SHIPPED, DELIVERED');
    await expect(enumInput).toHaveValue('PENDING, SHIPPED, DELIVERED');
    await enumInput.blur();
    await expect(enumInput).toHaveValue('PENDING, SHIPPED, DELIVERED');

    // 4. Native Ctrl/Cmd+Z while focused inside an input must NOT undo canvas nodes
    await nameInput.click();
    await nameInput.fill('OrderRecord');
    await expect(nameInput).toHaveValue('OrderRecord');
    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
    await page.keyboard.press(`${modifier}+z`);
    await page.waitForTimeout(150);
    // Node must still exist with all 3 attributes (canvas undo did not hijack the input)
    await expect(page.locator('.react-flow__node')).toHaveCount(1);
    await expect(node.getByLabel('Enum values for field2')).toBeVisible();
  });

  test('keeps toolbar single-row, docked inspector, validation popover, sidebar, controls, and code preview free of overlaps', async ({
    page,
  }) => {
    // Load E-Commerce template for realistic density
    await page.getByRole('button', { name: /Browse Templates/i }).click();
    await page.locator('button', { hasText: /E-Commerce/i }).first().click();
    await expect(page.locator('.react-flow__node')).toHaveCount(12, { timeout: 10000 });

    // Click an entity in Sidebar -> selects & opens docked right Inspector on Entity tab
    const sidebar = page.getByRole('complementary', { name: 'Project configuration' });
    await sidebar.getByRole('button', { name: /Order\b/ }).first().click();
    const inspector = page.getByTestId('inspector-drawer');
    await expect(inspector).toBeVisible();
    await expect(inspector.getByRole('tab', { name: 'Entity' })).toHaveAttribute('aria-selected', 'true');

    // Trigger a real backend validation error by clearing Order's name inside Inspector
    const inspectorNameInput = inspector.getByLabel('Entity Name');
    await inspectorNameInput.fill('');
    await inspectorNameInput.blur();

    // Validation pill in toolbar should show Issues (and NO floating bottom-left box should cover sidebar)
    const validationPill = page.getByTestId('validation-status-pill');
    await expect(validationPill).toContainText(/Issue/i, { timeout: 6000 });

    // Open Code Preview Drawer as well to stress-test full HUD density
    const toolbar = page.getByTestId('canvas-toolbar');
    await toolbar.getByRole('button', { name: /Show Preview/i }).click();
    const codePreview = page.locator('[data-code-preview-body]');
    await expect(codePreview).toBeVisible({ timeout: 4000 });

    // Check every visible button inside toolbar is single-row and non-overlapping, and stays inside toolbar bounds
    const toolbarMetrics = await toolbar.evaluate((bar) => {
      const barRect = bar.getBoundingClientRect();
      const buttons = Array.from(bar.querySelectorAll('button')).filter((b) => {
        const r = b.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      return {
        barRect: { left: barRect.left, right: barRect.right, top: barRect.top, bottom: barRect.bottom },
        scrollWidth: bar.scrollWidth,
        clientWidth: bar.clientWidth,
        buttons: buttons.map((b) => {
          const r = b.getBoundingClientRect();
          return {
            text: (b.textContent || b.getAttribute('aria-label') || '').trim(),
            left: r.left,
            right: r.right,
            top: r.top,
            bottom: r.bottom,
          };
        }),
      };
    });

    // No horizontal overflow clipping in toolbar even with Inspector open at 1440px
    expect(toolbarMetrics.scrollWidth).toBeLessThanOrEqual(toolbarMetrics.clientWidth + 2);
    const firstTop = toolbarMetrics.buttons[0].top;
    for (let i = 0; i < toolbarMetrics.buttons.length; i++) {
      const btn = toolbarMetrics.buttons[i];
      expect(Math.abs(btn.top - firstTop)).toBeLessThanOrEqual(8);
      expect(btn.right).toBeLessThanOrEqual(toolbarMetrics.barRect.right + 2);
      for (let j = i + 1; j < toolbarMetrics.buttons.length; j++) {
        expect(boxesOverlap(btn, toolbarMetrics.buttons[j], 0)).toBe(false);
      }
    }

    // Check HUD containers do NOT overlap each other
    const sidebarBox = (await sidebar.boundingBox())!;
    const toolbarBox = (await toolbar.boundingBox())!;
    const inspectorBox = (await inspector.boundingBox())!;
    const controlsBox = (await page.locator('.react-flow__controls').boundingBox())!;
    const minimapBox = (await page.locator('.react-flow__minimap').boundingBox())!;
    const previewBox = (await codePreview.boundingBox())!;

    const toRect = (b: { x: number; y: number; width: number; height: number }) => ({
      left: b.x,
      right: b.x + b.width,
      top: b.y,
      bottom: b.y + b.height,
    });

    expect(boxesOverlap(toRect(sidebarBox), toRect(toolbarBox))).toBe(false);
    expect(boxesOverlap(toRect(sidebarBox), toRect(controlsBox))).toBe(false);
    expect(boxesOverlap(toRect(sidebarBox), toRect(previewBox))).toBe(false);
    expect(boxesOverlap(toRect(toolbarBox), toRect(inspectorBox))).toBe(false);
    expect(boxesOverlap(toRect(minimapBox), toRect(inspectorBox))).toBe(false);
    expect(boxesOverlap(toRect(controlsBox), toRect(previewBox))).toBe(false);
    expect(boxesOverlap(toRect(minimapBox), toRect(previewBox))).toBe(false);

    // Open Validation Popover and capture full workspace HUD screenshot in dark mode
    await validationPill.click();
    const validationPopover = page.getByTestId('validation-popover');
    await expect(validationPopover).toBeVisible();
    await page.screenshot({ path: 'test-results/erd-verify-hud-dark.png', fullPage: true });

    // Clicking a relationship validation issue switches Inspector to the Relation tab
    const relIssueButton = validationPopover.getByRole('button', { name: /Relationship #/i }).first();
    if (await relIssueButton.isVisible()) {
      await relIssueButton.click();
      await expect(inspector.getByRole('tab', { name: 'Relation' })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      await expect(validationPopover).not.toBeVisible();
    }

    // Re-open Validation Popover and click the unnamed entity issue -> switches back to Entity tab
    await validationPill.click();
    await expect(validationPopover).toBeVisible();
    await validationPopover.getByRole('button', { name: /Entity name is missing/i }).click();
    await expect(inspector.getByRole('tab', { name: 'Entity' })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    // Switch to light mode and capture screenshot
    await page.getByRole('button', { name: 'Toggle theme' }).click();
    await page.waitForTimeout(250);
    await page.screenshot({ path: 'test-results/erd-verify-hud-light.png', fullPage: true });
  });
});
