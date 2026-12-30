import { expect, test, type Page } from '@playwright/test';
import { group } from './group-user551.js';

test.use({ viewport: { width: 1450, height: 1120 }, locale: 'it-IT' });

const checkMembers = async (page: Page, count: number, compact: boolean) => {
  const panel = page.getByRole('dialog', { name: 'Impostazioni del gruppo' });
  await page.getByRole('button', { name: 'Impostazioni del gruppo' }).click();
  const members = panel.getByRole('tabpanel', { name: 'Membri', exact: true });
  const last = members.getByText('socio_' + (count - 1), { exact: true });
  await expect(last).toBeVisible();
  const geometry = await last.evaluate(element => {
    const scrollers = [];
    let clippedHorizontally = false;
    for (let node: Element | null = element; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (
        node.clientHeight &&
        node.scrollHeight > node.clientHeight + 1 &&
        /scroll|auto/.test(style.overflowY)
      ) {
        scrollers.push({
          available: node.clientHeight,
          total: node.scrollHeight,
        });
      }
      if (
        node.clientWidth &&
        node.scrollWidth > node.clientWidth + 1 &&
        /scroll|auto/.test(style.overflowX)
      ) {
        clippedHorizontally = true;
      }
      if (node.getAttribute('role') === 'dialog') break;
    }
    return { scrollers, clippedHorizontally };
  });
  // Then no list scrolls unnecessarily, and even on a short screen there is only one scrolling area
  expect(geometry.clippedHorizontally).toBeFalsy();
  expect(
    geometry.scrollers.length,
    JSON.stringify(geometry),
  ).toBeLessThanOrEqual(compact ? 1 : 0);
  if (compact) await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport({ ratio: 1 });
  await expect(panel).toBeInViewport({ ratio: 1 });
  for (const name of ['Media', 'Impostazioni', 'Membri']) {
    await panel.getByRole('tab', { name, exact: true }).click();
    await expect(
      panel.getByRole('tabpanel', { name, exact: true }),
    ).toBeVisible();
  }
  await panel.getByRole('button', { name: 'Chiudi' }).last().click();
  await expect(panel).toBeHidden();
};

for (const count of [3, 7]) {
  test(
    'Membri usa lo spazio disponibile con ' + count + ' partecipanti',
    async ({ page, browser }) => {
      test.setTimeout(90_000);
      // Given a real group accepted by every invited participant
      const conversation = await group(page, browser, count);
      try {
        // When the creator and a member inspect the group on tall and short displays
        for (const actor of [page, conversation.member]) {
          for (const viewport of [
            { width: 1450, height: 1120 },
            { width: 390, height: 844 },
            { width: 360, height: 540 },
          ]) {
            await actor.setViewportSize(viewport);
            await checkMembers(
              actor,
              count,
              viewport.height === 540 || (viewport.width === 390 && count > 3),
            );
          }
        }
      } finally {
        await conversation.close();
      }
    },
  );
}
