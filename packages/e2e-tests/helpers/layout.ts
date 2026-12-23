import { Locator, Page, expect } from "@playwright/test";

import { waitFor } from "./utils";

type ToolboxLayout = "bottom" | "full" | "ide" | "left";

const SIDE_PANEL_TOGGLE = '[data-test-name="ToolbarButton-ExpandSidePanel"]';

export async function closeSidePanel(page: Page): Promise<void> {
  if (!(await isSidePanelCollapsed(page))) {
    await page.locator(SIDE_PANEL_TOGGLE).click();
  }
  await page.locator(`${SIDE_PANEL_TOGGLE}[aria-label="Expand side panel"]`).waitFor();
}

export async function getToolboxLayout(page: Page): Promise<ToolboxLayout | null> {
  await showUserOptionsDropdown(page);

  const element = await page.waitForSelector("[data-layout-option-selected]");
  const layout = await element.getAttribute("data-layout-option");

  expect(layout).not.toBeNull();

  return layout as ToolboxLayout;
}

export async function hideUserOptionsDropdown(page: Page) {
  const button = await page.waitForSelector('[data-test-id="UserOptions-DropdownButton"]');
  const state = await button.getAttribute("data-dropdown-state");
  if (state !== "closed") {
    await page.keyboard.press("Escape");

    await waitFor(async () => {
      const state = await button.getAttribute("data-dropdown-state");
      expect(state).toBe("closed");
    });
  }
}

async function isSidePanelCollapsed(page: Page): Promise<boolean> {
  const label = await page.locator(SIDE_PANEL_TOGGLE).getAttribute("aria-label");
  return label === "Expand side panel";
}

// Clicking the button of a panel that is already open collapses the side panel. The buttons tell
// whether it is open, but its content doesn't, because an accordion renders its panes a frame late.
export async function openSidePanel(
  page: Page,
  buttonName: "PauseInformation" | "SourceExplorer",
  pane: Locator
): Promise<void> {
  const button = page.locator(`[data-test-name="ToolbarButton-${buttonName}"]`);
  const isSelected = (await button.getAttribute("aria-pressed")) === "true";
  if (!isSelected || (await isSidePanelCollapsed(page))) {
    await button.click();
  }
  await pane.waitFor();
}

export async function showUserOptionsDropdown(page: Page) {
  const button = await page.waitForSelector('[data-test-id="UserOptions-DropdownButton"]');
  const state = await button.getAttribute("data-dropdown-state");
  if (state === "closed") {
    await button.click();
  }

  await page.waitForSelector('[data-test-id="UserOptions-Dropdown"] [data-layout-option]');
}

export async function toggleToolboxLayout(page: Page, layout: ToolboxLayout): Promise<void> {
  await showUserOptionsDropdown(page);

  const element = await page.waitForSelector(`[data-layout-option="${layout}"]`);
  await element.click();

  // Changing layout options will not close the menu
  await hideUserOptionsDropdown(page);
}

export async function verifyToolboxLayout(page: Page, expected: ToolboxLayout): Promise<void> {
  await expect(await getToolboxLayout(page)).toBe(expected);
}

export async function verifyToolboxLayoutOptions(
  page: Page,
  expectedOptions: ToolboxLayout[]
): Promise<void> {
  await showUserOptionsDropdown(page);

  await page.waitForSelector("[data-layout-option]");

  const elements = page.locator("[data-layout-option]");
  const count = await elements.count();

  let actualOptions = [];
  for (let index = 0; index < count; index++) {
    const element = elements.nth(index);
    const option = await element.getAttribute("data-layout-option");
    actualOptions.push(option);
  }

  expect(actualOptions.sort()).toEqual(expectedOptions.sort());
}
