import { test, expect } from '@playwright/test';
import * as fs from 'fs';

test.describe('Diagram Import', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');
  });

  test('exports and re-imports a .scaffy.json diagram from the sidebar', async ({ page }) => {
    // Set project metadata and import a diagram via Diagram JSON first so we have nodes + an edge
    await page.locator('button[title*="Import diagram"]').click();
    await page.getByRole('button', { name: 'Diagram JSON' }).click();

    const initialSchema = {
      projectName: 'ShopApp',
      basePackage: 'com.acme.shop',
      targetFramework: 'SPRING_BOOT',
      enabledFeatures: { lombok: true, openApi: true },
      nodes: [
        {
          id: 'entity_customer',
          type: 'entityNode',
          position: { x: 120, y: 140 },
          data: {
            name: 'Customer',
            tableName: 'customers',
            softDelete: false,
            attributes: [
              { name: 'id', type: 'Long', primaryKey: true, nullable: false, unique: true, defaultValue: null },
              { name: 'email', type: 'String', primaryKey: false, nullable: false, unique: true, defaultValue: null },
            ],
          },
        },
        {
          id: 'entity_invoice',
          type: 'entityNode',
          position: { x: 560, y: 180 },
          data: {
            name: 'Invoice',
            tableName: 'invoices',
            softDelete: true,
            attributes: [
              { name: 'id', type: 'Long', primaryKey: true, nullable: false, unique: true, defaultValue: null },
              { name: 'total', type: 'BigDecimal', primaryKey: false, nullable: false, unique: false, defaultValue: null },
            ],
          },
        },
      ],
      edges: [
        {
          id: 'edge_customer_invoice',
          source: 'entity_invoice',
          target: 'entity_customer',
          type: 'relationship',
          animated: false,
          data: {
            type: 'MANY_TO_ONE',
            fromField: 'customer',
            toField: 'invoices',
            fromNullable: false,
            toNullable: true,
            cascade: ['PERSIST', 'MERGE'],
            joinTable: null,
          },
        },
      ],
    };

    await page.locator('textarea').fill(JSON.stringify(initialSchema));
    await page.getByRole('button', { name: 'Import Schema' }).click();

    await expect(page.locator('.react-flow__node')).toHaveCount(2);
    await expect(page.locator('.react-flow__edge')).toHaveCount(1);
    await expect(page.locator('aside input[placeholder="MyProject"]')).toHaveValue('ShopApp');

    // Export the diagram from the sidebar
    const downloadPromise = page.waitForEvent('download');
    await page.locator('aside button:has-text("Export")').click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('shopapp.scaffy.json');
    const exportedPath = await download.path();
    expect(exportedPath).toBeTruthy();
    const exportedContent = fs.readFileSync(exportedPath!, 'utf-8');

    // Reset page state
    await page.reload();
    await page.waitForLoadState('networkidle');
    await expect(page.locator('.react-flow__node')).toHaveCount(0);

    // Re-import the exported .scaffy.json via sidebar file input
    const fileInput = page.locator('aside input[type="file"][accept=".json,.scaffy.json"]');
    await fileInput.setInputFiles({
      name: 'shopapp.scaffy.json',
      mimeType: 'application/json',
      buffer: Buffer.from(exportedContent, 'utf-8'),
    });

    await expect(page.getByText('Diagram imported successfully')).toBeVisible();
    await expect(page.locator('aside input[placeholder="MyProject"]')).toHaveValue('ShopApp');
    await expect(page.locator('aside input[placeholder="com.example.project"]')).toHaveValue('com.acme.shop');
    await expect(page.locator('.react-flow__node')).toHaveCount(2);
    await expect(page.locator('.react-flow__edge')).toHaveCount(1);
    await expect(page.locator('.react-flow__node input[value="Customer"]')).toHaveCount(1);
    await expect(page.locator('.react-flow__node input[value="Invoice"]')).toHaveCount(1);
  });

  test('rejects invalid diagram JSON without clearing existing entities', async ({ page }) => {
    await page.click('button:has-text("Add Entity Node")');
    await expect(page.locator('.react-flow__node')).toHaveCount(1);

    const fileInput = page.locator('aside input[type="file"][accept=".json,.scaffy.json"]');
    await fileInput.setInputFiles({
      name: 'invalid.scaffy.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ hello: 'world' }), 'utf-8'),
    });

    await expect(page.getByText(/Failed to parse diagram file/i)).toBeVisible();
    await expect(page.locator('.react-flow__node')).toHaveCount(1);
  });

  test('imports SQL DDL with inline REFERENCES and prevents empty SQL from wiping diagram', async ({ page }) => {
    await page.locator('button[title*="Import diagram"]').click();

    const ddl = `
      CREATE TABLE public.users (
        id BIGSERIAL PRIMARY KEY,
        email VARCHAR(255) NOT NULL UNIQUE,
        active BOOL NOT NULL,
        CONSTRAINT uq_email UNIQUE (email)
      );
      CREATE TABLE public.orders (
        id SERIAL PRIMARY KEY,
        total NUMERIC(10, 2) NOT NULL,
        user_id BIGINT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
        CONSTRAINT chk_total CHECK (total >= 0)
      );
    `;

    await page.locator('textarea').fill(ddl);
    await page.getByRole('button', { name: 'Import Schema' }).click();

    await expect(page.locator('.react-flow__node')).toHaveCount(2, { timeout: 10000 });
    await expect(page.locator('.react-flow__edge')).toHaveCount(1);
    await expect(page.locator('.react-flow__node input[value="Users"]')).toHaveCount(1);
    await expect(page.locator('.react-flow__node input[value="Orders"]')).toHaveCount(1);

    // Invalid/non-table SQL should show an error inside modal and keep existing 2 nodes intact
    await page.locator('button[title*="Import diagram"]').click();
    await page.locator('textarea').fill('SELECT 1;');
    await page.getByRole('button', { name: 'Import Schema' }).click();

    await expect(page.getByText(/No tables found in the provided SQL DDL/i)).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.locator('.react-flow__node')).toHaveCount(2);
  });
});
