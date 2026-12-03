import {
  type ChromeCdpPage,
  type RenderedViewportCapture,
  installedChromeBinary,
  withChromePage as withRawChromePage,
} from "./chrome-cdp-page.server";

export interface BrowserStateObservation {
  observed: boolean;
  detail: string;
}

export type { RenderedViewportCapture } from "./chrome-cdp-page.server";

export interface AppBrowserInspection {
  browser: "chrome-cdp";
  wide: RenderedViewportCapture;
  compact: RenderedViewportCapture;
  primaryInteraction: BrowserStateObservation;
  emptyOrErrorState: BrowserStateObservation;
}

export class AppBrowserInspectionError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "AppBrowserInspectionError";
    this.code = code;
  }
}

export async function inspectAppInBrowser(url: string): Promise<AppBrowserInspection> {
  const origin = requiredLoopbackOrigin(url);
  const chrome = installedChromeBinary();
  if (!chrome) {
    throw new AppBrowserInspectionError(
      "visual_inspection_unavailable",
      "Host browser inspection is unavailable because Chrome or Chromium was not found.",
    );
  }

  const wide = await inspectPrimaryInteraction(chrome, url, origin, 1280, 800);
  const compact = await inspectEmptyOrErrorState(chrome, url, origin, 390, 844);
  return {
    browser: "chrome-cdp",
    wide: wide.capture,
    compact: compact.capture,
    primaryInteraction: wide.observation,
    emptyOrErrorState: compact.observation,
  };
}

async function inspectPrimaryInteraction(
  chrome: string,
  url: string,
  origin: string,
  width: number,
  height: number,
): Promise<{ capture: RenderedViewportCapture; observation: BrowserStateObservation }> {
  return withChromePage(chrome, width, height, async (page) => {
    await page.restrictToOrigin(origin);
    await page.navigate(url);
    const prepared = await page.evaluate<PreparedPrimary>(PRIMARY_PREPARE_EXPRESSION);
    if (!prepared.actionFound) {
      return {
        capture: await page.capture(width, height),
        observation: {
          observed: false,
          detail: "No visible enabled primary action was found in the rendered app.",
        },
      };
    }

    await sleep(250);
    const settled = await page.evaluate<PageFingerprint>(PAGE_FINGERPRINT_EXPRESSION);
    await page.evaluate(PRIMARY_CLICK_EXPRESSION);
    await sleep(500);
    await page.waitForDocument();
    const after = await page.evaluate<PageFingerprint>(PAGE_FINGERPRINT_EXPRESSION);
    const changedSignals = INTERACTION_SIGNAL_KEYS.filter(
      (signal) =>
        prepared.before.signals[signal] === settled.signals[signal] &&
        settled.signals[signal] !== after.signals[signal],
    );
    const changed = changedSignals.length > 0;
    return {
      capture: await page.capture(width, height),
      observation: {
        observed: changed,
        detail: changed
          ? `The host activated “${prepared.actionLabel}” and observed targeted ${changedSignals.map((signal) => INTERACTION_SIGNAL_LABELS[signal]).join(", ")} state change.`
          : `The host activated “${prepared.actionLabel}” but observed no targeted navigation, persisted, control, action, or result state change.`,
      },
    };
  });
}

async function inspectEmptyOrErrorState(
  chrome: string,
  url: string,
  origin: string,
  width: number,
  height: number,
): Promise<{ capture: RenderedViewportCapture; observation: BrowserStateObservation }> {
  return withChromePage(chrome, width, height, async (page) => {
    await page.restrictToOrigin(origin);
    await page.navigate(url);
    const before = await page.evaluate<SemanticState>(SEMANTIC_STATE_EXPRESSION);
    if (before.observed) {
      return {
        capture: await page.capture(width, height),
        observation: { observed: true, detail: before.detail },
      };
    }

    const action = await page.evaluate<ActionResult>(EMPTY_ACTION_EXPRESSION);
    if (!action.actionFound) {
      return {
        capture: await page.capture(width, height),
        observation: {
          observed: false,
          detail:
            "No semantic empty or error state and no primary action were available in the compact viewport.",
        },
      };
    }
    await sleep(350);
    await page.waitForDocument();
    const after = await page.evaluate<SemanticState>(SEMANTIC_STATE_EXPRESSION);
    return {
      capture: await page.capture(width, height),
      observation: {
        observed: after.observed,
        detail: after.observed
          ? after.detail
          : `Activating “${action.actionLabel}” with empty controls did not expose a semantic empty or error state.`,
      },
    };
  });
}

interface PageFingerprint {
  digest: string;
  signals: Record<InteractionSignal, string>;
}

const INTERACTION_SIGNAL_KEYS = ["navigation", "storage", "controls", "action", "results"] as const;
type InteractionSignal = (typeof INTERACTION_SIGNAL_KEYS)[number];
const INTERACTION_SIGNAL_LABELS: Record<InteractionSignal, string> = {
  navigation: "navigation",
  storage: "persisted",
  controls: "control",
  action: "action",
  results: "result",
};

interface PreparedPrimary {
  actionFound: boolean;
  actionLabel: string;
  before: PageFingerprint;
}

interface ActionResult {
  actionFound: boolean;
  actionLabel: string;
}

interface SemanticState {
  observed: boolean;
  detail: string;
}

const VISIBLE_HELPER = `
const visible = (element) => {
  if (!(element instanceof HTMLElement)) return false;
  const style = getComputedStyle(element);
  const rect = element.getBoundingClientRect();
  return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) > 0 && rect.width > 0 && rect.height > 0;
};`;

const ACTION_HELPER = `
const actionSelectors = [
  "[data-factory-primary]",
  "[data-primary-action]",
  "button[type='submit'], input[type='submit']",
  "button",
  "[role='button']",
];
const enabledAction = (element) =>
  visible(element) &&
  !("disabled" in element && element.disabled) &&
  element.getAttribute("aria-disabled") !== "true";
const preparedAction = window.__openkalsFactoryPrimary;
let action = preparedAction instanceof HTMLElement && document.contains(preparedAction)
  ? preparedAction
  : null;
if (!action) {
  for (const selector of actionSelectors) {
    action = [...document.querySelectorAll(selector)].find((element) => enabledAction(element)) ?? null;
    if (action) break;
  }
}
const actionLabel = action
  ? ((action.innerText || action.getAttribute("aria-label") || action.getAttribute("value") || "primary action").trim())
  : "primary action";
const preparedRoot = window.__openkalsFactoryPrimaryRoot;
const interactionRoot = preparedRoot instanceof HTMLElement && document.contains(preparedRoot)
  ? preparedRoot
  : action?.closest("[data-factory-primary-scope], [data-primary-scope], form, dialog, main, section, article") ?? action?.parentElement ?? document.querySelector("main") ?? document.body;
if (action) {
  window.__openkalsFactoryPrimary = action;
  window.__openkalsFactoryPrimaryRoot = interactionRoot;
}`;

const FINGERPRINT_HELPER = `
const pageFingerprint = () => {
  const hash = (raw) => {
    let value = 2166136261;
    for (let index = 0; index < raw.length; index += 1) {
      value ^= raw.charCodeAt(index);
      value = Math.imul(value, 16777619);
    }
    return String(value >>> 0);
  };
  const storage = (store) => {
    try {
      return Object.keys(store).sort().map((key) => [key, store.getItem(key)]);
    } catch {
      return [["unavailable"]];
    }
  };
  const stateText = (element) => (element.innerText || element.textContent || element.getAttribute("aria-label") || "").trim();
  const controls = interactionRoot
    ? [...interactionRoot.querySelectorAll("input, textarea, select")].map((element) => ({
        tag: element.tagName,
        id: element.id,
        name: element.getAttribute("name"),
        type: element.getAttribute("type"),
        value: element.value,
        checked: element instanceof HTMLInputElement ? element.checked : null,
        selected: element instanceof HTMLSelectElement ? [...element.selectedOptions].map((option) => option.value) : null,
        disabled: element.disabled,
        readOnly: "readOnly" in element ? element.readOnly : null,
        invalid: element.getAttribute("aria-invalid"),
        validation: element.validationMessage,
      }))
    : [];
  const actionState = action
    ? {
        tag: action.tagName,
        id: action.id,
        label: actionLabel,
        value: action.getAttribute("value"),
        disabled: "disabled" in action ? Boolean(action.disabled) : false,
        busy: action.getAttribute("aria-busy"),
        pressed: action.getAttribute("aria-pressed"),
        expanded: action.getAttribute("aria-expanded"),
        selected: action.getAttribute("aria-selected"),
        checked: action.getAttribute("aria-checked"),
        state: action.getAttribute("data-state"),
      }
    : null;
  const resultSelector = "[data-factory-result], [data-primary-result], [data-result], [data-output], [role='status'], [role='alert'], [aria-live]:not([aria-live='off'])";
  const collectionSelector = "[data-factory-primary-results] > *, [data-primary-results] > *, [data-results] > *, [role='list'] > [role='listitem'], ul > li, ol > li, tbody > tr";
  const results = interactionRoot
    ? [...interactionRoot.querySelectorAll(resultSelector)]
        .filter((element) => visible(element))
        .map((element) => [element.tagName, element.id, element.getAttribute("role"), stateText(element)])
    : [];
  const collections = interactionRoot
    ? [...interactionRoot.querySelectorAll(collectionSelector)]
        .filter((element) => visible(element))
        .map((element) => [element.tagName, element.id, stateText(element)])
    : [];
  let historyState = "";
  try {
    historyState = JSON.stringify(history.state);
  } catch {
    historyState = "unavailable";
  }
  const rawSignals = {
    navigation: JSON.stringify([location.href, history.length, historyState]),
    storage: JSON.stringify([storage(localStorage), storage(sessionStorage)]),
    controls: JSON.stringify(controls),
    action: JSON.stringify(actionState),
    results: JSON.stringify([results, collections]),
  };
  const signals = Object.fromEntries(Object.entries(rawSignals).map(([key, value]) => [key, hash(value)]));
  return { digest: hash(JSON.stringify(signals)), signals };
};`;

const PRIMARY_PREPARE_EXPRESSION = `(() => {
  ${VISIBLE_HELPER}
  ${ACTION_HELPER}
  ${FINGERPRINT_HELPER}
  if (!action) return { actionFound: false, actionLabel, before: pageFingerprint() };
  const controls = interactionRoot
    ? [...interactionRoot.querySelectorAll("input, textarea, select")].filter((element) => visible(element) && !element.disabled)
    : [];
  for (const element of controls) {
    if (element instanceof HTMLSelectElement) {
      const option = [...element.options].find((item) => !item.disabled && item.value.length > 0);
      if (option) {
        element.value = option.value;
        element.dispatchEvent(new Event("change", { bubbles: true }));
      }
      continue;
    }
    if (element instanceof HTMLInputElement && (element.type === "checkbox" || element.type === "radio")) {
      if (!element.checked) element.click();
      continue;
    }
    if (element instanceof HTMLInputElement && ["button", "submit", "reset", "file", "hidden", "image"].includes(element.type)) continue;
    const value = element instanceof HTMLInputElement && element.type === "number" ? "7" : "Factory verification item";
    const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    if (setter) setter.call(element, value);
    else element.value = value;
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }
  window.__openkalsFactoryPrimary = action;
  window.__openkalsFactoryPrimaryRoot = interactionRoot;
  return { actionFound: true, actionLabel, before: pageFingerprint() };
})()`;

const PRIMARY_CLICK_EXPRESSION = `(() => {
  const action = window.__openkalsFactoryPrimary;
  if (action instanceof HTMLElement) action.click();
  return true;
})()`;

const PAGE_FINGERPRINT_EXPRESSION = `(() => {
  ${VISIBLE_HELPER}
  ${ACTION_HELPER}
  ${FINGERPRINT_HELPER}
  return pageFingerprint();
})()`;

const SEMANTIC_STATE_EXPRESSION = `(() => {
  ${VISIBLE_HELPER}
  const candidates = [...document.querySelectorAll("[data-factory-empty-state], [data-empty-state], [data-state='empty'], [data-error], [role='alert'], [aria-live]:not([aria-live='off']), [aria-invalid='true']")]
    .filter((element) => visible(element));
  const invalid = window.__openkalsFactoryEmptyAttempted
    ? [...document.querySelectorAll("input:invalid, textarea:invalid, select:invalid")].filter((element) => visible(element))
    : [];
  const element = candidates.find((candidate) => (candidate.innerText || candidate.getAttribute("aria-label") || "").trim().length > 0) ?? invalid[0] ?? null;
  if (!element) return { observed: false, detail: "No semantic empty or error state is visible." };
  const text = (element.innerText || element.getAttribute("aria-label") || element.validationMessage || "Invalid input").trim();
  return { observed: true, detail: "The host observed the semantic empty/error state: " + text.slice(0, 160) };
})()`;

const EMPTY_ACTION_EXPRESSION = `(() => {
  ${VISIBLE_HELPER}
  ${ACTION_HELPER}
  if (!action) return { actionFound: false, actionLabel };
  window.__openkalsFactoryEmptyAttempted = true;
  action.click();
  return { actionFound: true, actionLabel };
})()`;

async function withChromePage<T>(
  chrome: string,
  width: number,
  height: number,
  work: (page: ChromeCdpPage) => Promise<T>,
): Promise<T> {
  try {
    return await withRawChromePage(chrome, width, height, work);
  } catch (error) {
    if (error instanceof AppBrowserInspectionError) throw error;
    throw new AppBrowserInspectionError(
      "visual_inspection_unavailable",
      error instanceof Error
        ? `Host browser inspection failed: ${error.message}`
        : "Host browser inspection failed.",
    );
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function requiredLoopbackOrigin(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new AppBrowserInspectionError(
      "visual_inspection_unavailable",
      "Host browser inspection requires a valid loopback URL.",
    );
  }
  if (
    parsed.protocol !== "http:" ||
    parsed.hostname !== "127.0.0.1" ||
    !parsed.port ||
    parsed.username ||
    parsed.password
  ) {
    throw new AppBrowserInspectionError(
      "visual_inspection_unavailable",
      "Host browser inspection is restricted to an explicit 127.0.0.1 HTTP port.",
    );
  }
  return parsed.origin;
}
