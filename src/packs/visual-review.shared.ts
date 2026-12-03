import type { PageProof, VisualCheck } from "../projections/run-report.shared";

export interface VisualReview {
  status: VisualCheck["status"];
  detail: string;
}

export function reviewCapturedUi(page: PageProof | null | undefined): VisualReview {
  if (!page) {
    return {
      status: "pending",
      detail: "Independent visual review waits on a captured primary page.",
    };
  }
  const statusOk = page.status !== null && page.status >= 200 && page.status < 400;
  const body = page.body ?? "";
  const visible = visibleText(page.body);
  if (!statusOk || visible.length === 0) {
    return {
      status: "failed",
      detail: `Primary page ${String(page.status ?? "no response")} has no user-visible UI.`,
    };
  }
  if (isHealthJsonUi(visible, body)) {
    return {
      status: "failed",
      detail: "Health JSON is not the product UI.",
    };
  }
  if (!hasUsableProductChrome(body)) {
    return {
      status: "failed",
      detail:
        "Primary page is not usable product chrome: labeled fields and a working primary action are required.",
    };
  }
  return {
    status: "verified",
    detail: `Independent review of the running UI: ${visible.slice(0, 160)}`,
  };
}

export function reviewProductLook(page: PageProof | null | undefined): VisualReview {
  const chrome = reviewCapturedUi(page);
  if (chrome.status !== "verified") {
    return chrome.status === "pending"
      ? chrome
      : {
          status: "failed",
          detail: `${chrome.detail} Product look is not met.`,
        };
  }
  const body = page?.body ?? "";
  // This is an HTML baseline, not a judgment of taste or proof of browser behavior.
  // Screenshot-based Checker review owns intent fit, contrast and responsive composition.
  const missing: string[] = [];
  if (!hasProductLayout(body))
    missing.push(
      'Missing semantic content region: wrap the product content in <main>, <section>, <article>, or an element with role="main" or role="region".',
    );
  if (!hasDesignedStyles(body))
    missing.push(
      "Missing designed CSS: provide typography, color, and spacing for the product content and controls.",
    );
  if (missing.length > 0) {
    return {
      status: "failed",
      detail: `Primary page is not a real product look: ${missing.join(" ")} Browser review must still verify the intended journey and visual quality.`,
    };
  }
  return {
    status: "verified",
    detail:
      "Primary page has styled content and usable controls. Intent fit and visual quality require independent browser review.",
  };
}

function hasDesignedStyles(body: string): boolean {
  const css = styleText(body);
  if (css.length >= 160 && hasLayoutCss(css)) {
    return true;
  }
  return /rel\s*=\s*["']stylesheet["']/i.test(body);
}

function hasLayoutCss(css: string): boolean {
  return (
    /(?:padding|margin|display|grid|flex|font-family|letter-spacing)/i.test(css) &&
    /(?:background|color\s*:)/i.test(css)
  );
}

function hasProductLayout(body: string): boolean {
  const content = /<(?:main|section|article)\b/i.test(body);
  return content || /\brole\s*=\s*["'](?:main|region)["']/i.test(body);
}

function styleText(body: string): string {
  const blocks = [...body.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)];
  return blocks.map((match) => match[1] ?? "").join("\n");
}

function visibleText(body: string | null): string {
  if (!body) {
    return "";
  }
  const title = body.match(/<title>([^<]*)<\/title>/i)?.[1]?.trim();
  const text = body
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return title && !text.toLowerCase().includes(title.toLowerCase())
    ? `${title} ${text}`
    : text || title || "";
}

function isHealthJsonUi(visible: string, body: string): boolean {
  const trimmedBody = body.trim();
  if (trimmedBody.startsWith("{") || trimmedBody.startsWith("[")) {
    return true;
  }
  const compact = visible.replace(/\s+/g, " ").trim().toLowerCase();
  if (compact === "ok" || compact === "ok true") {
    return true;
  }
  return /^\{\s*"?ok"?/.test(compact);
}

function hasInteractiveProductChrome(body: string): boolean {
  const hasControl = /<(?:button|input|textarea|select|label)\b/i.test(body);
  const hasLabeledAction =
    /<(?:button|a)\b[^>]*>\s*[^<\s]/i.test(body) ||
    /\baria-label\s*=/i.test(body) ||
    /\bplaceholder\s*=/i.test(body) ||
    /<label\b/i.test(body);
  return hasControl && hasLabeledAction;
}

function hasUsableProductChrome(body: string): boolean {
  if (hasInteractiveProductChrome(body)) return true;
  return hasProductLayout(body) && hasDesignedStyles(body) && visibleText(body).length >= 3;
}
