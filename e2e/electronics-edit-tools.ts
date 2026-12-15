import { expect, type Page } from '@playwright/test';

/** Wide screens expose the commands inline. Compact layouts use the Edit popover. */
export async function setEditToolsOpen(page: Page, open: boolean, touch: boolean) {
  const toggle = page.getByRole('button', { name: 'Правка', exact: true });
  if (!(await toggle.isVisible())) return;
  if ((await toggle.getAttribute('aria-expanded')) !== String(open)) {
    if (touch) await toggle.tap();
    else await toggle.click();
  }
  await expect(toggle).toHaveAttribute('aria-expanded', String(open));
}
