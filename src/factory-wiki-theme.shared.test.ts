import { describe, expect, test } from "vitest";
import { wikiThemeCss } from "./factory-wiki-theme.shared";

const theme = {
  colors: {
    accent: "accent-sentinel",
    accentForeground: "accent-foreground-sentinel",
    border: "border-sentinel",
    foreground: "foreground-sentinel",
    foregroundMuted: "muted-sentinel",
    statusDanger: "danger-sentinel",
    statusSuccess: "success-sentinel",
    surface0: "ground-sentinel",
    surface1: "panel-sentinel",
  },
};

describe("wikiThemeCss", () => {
  test("shares exact scaled prototype metrics between Markdown levels and document body", () => {
    const css = wikiThemeCss({
      ...theme,
      typography: {
        uiFamily: "custom-ui",
        displayFamily: "custom-display",
        dataFamily: "custom-data",
        baseSize: 21,
      },
    });
    expect(css).toMatch(
      /\.markdown-body \{[^}]*font-size: 21px;[^}]*line-height: 32.55px;[^}]*font-weight: 400;/s,
    );
    expect(css).toMatch(/\.markdown-body h1 \{[^}]*font-size: 42px;[^}]*line-height: 52.5px;/s);
    expect(css).toMatch(/\.markdown-body h2 \{[^}]*font-size: 33px;/s);
    const h2Line = css.match(/\.markdown-body h2 \{[^}]*line-height: ([\d.]+)px;/s)?.[1];
    expect(Number(h2Line)).toBeCloseTo(42.9, 6);
    expect(css).toMatch(
      /\.markdown-body h6 \{[^}]*font-family: custom-ui;[^}]*font-size: 21px;[^}]*line-height: 31.5px;[^}]*font-weight: 500;/s,
    );
  });
  test("styles only Wiki-owned poppers with semantic theme tokens", () => {
    const css = wikiThemeCss({
      ...theme,
      typography: {
        uiFamily: "custom-ui-sentinel",
        displayFamily: "display-sentinel",
        dataFamily: "mono-sentinel",
        baseSize: 21,
      },
    });
    expect(css).toMatch(
      /\[data-factory-wiki-overlay\] \.tippy-box \{[^}]*color: foreground-sentinel;[^}]*background-color: ground-sentinel;[^}]*font-family: custom-ui-sentinel;[^}]*font-size: 18px;[^}]*border: 1px solid border-sentinel;[^}]*border-radius: 8px;/s,
    );
    expect(css).not.toMatch(/^\.tippy-box/m);
  });
  test("inherits platform fonts without a semantic host typography contract", () => {
    const css = wikiThemeCss(theme);
    expect(css).toContain("font-family: inherit;");
    expect(css).not.toContain("Georgia");
    expect(css).not.toContain("sans-serif");
  });
  test("applies the supplied data font to editor and rendered code rather than vendor defaults", () => {
    const css = wikiThemeCss({
      ...theme,
      typography: {
        uiFamily: "Arial",
        displayFamily: "Courier New",
        dataFamily: "custom-mono-sentinel",
        baseSize: 14,
      },
    });
    expect(css).toMatch(
      /\.CodeMirror,[\s\S]*?\.markdown-body code,[\s\S]*?\.markdown-body pre,[\s\S]*?\.markdown-body kbd \{\s*font-family: custom-mono-sentinel;/,
    );
  });
  test("preserves the host's CSS font stacks rather than quoting the entire stack as one family", () => {
    const css = wikiThemeCss({
      ...theme,
      typography: {
        uiFamily: '"Instrument Sans", "Helvetica Neue", sans-serif',
        dataFamily: '"IBM Plex Mono", monospace',
        displayFamily: '"Young Serif", Georgia, "Times New Roman", serif',
        baseSize: 14,
      },
    });
    expect(css).toContain('font-family: "Instrument Sans", "Helvetica Neue", sans-serif;');
    expect(css).not.toContain('font-family: "Young Serif", Georgia, "Times New Roman", serif;');
    expect(css).toMatch(
      /\.markdown-body h1 \{[^}]*font-family: "Instrument Sans", "Helvetica Neue", sans-serif;/s,
    );
    expect(css).toMatch(
      /\.markdown-body h2 \{[^}]*font-family: "Instrument Sans", "Helvetica Neue", sans-serif;/s,
    );
  });
  test("uses scoped soft Reading Room geometry and neutral links", () => {
    const css = wikiThemeCss(theme);

    expect(css).toContain("border-radius: 8px;");
    expect(css).toMatch(/\.markdown-body a \{[^}]*color: foreground-sentinel;/s);
    expect(css).toMatch(/\.markdown-body a \{[^}]*text-decoration: underline;/s);
    expect(css).not.toContain("accent-sentinel");
  });

  test("maps ByteMD interaction chrome to the theme without retaining vendor blue or red", () => {
    const css = wikiThemeCss(theme);

    expect(css).toMatch(
      /\.bytemd-toolbar-tab-active,[\s\S]*?\.bytemd-toolbar-icon-active,[\s\S]*?\.bytemd-sidebar-close:hover,[\s\S]*?\.bytemd-toc-active,[\s\S]*?\.bytemd-status-right span:hover \{[^}]*color: foreground-sentinel;/,
    );
    expect(css).toMatch(/\.bytemd-toolbar-tab-active \{[^}]*font-weight: 600;/s);
    expect(css).toMatch(/\.bytemd-status-error \{[^}]*color: danger-sentinel;/s);
    expect(css).not.toMatch(/#0366d6|#d73a49/);
  });

  test("uses each theme's foreground and danger tokens for ByteMD chrome", () => {
    const css = wikiThemeCss({
      colors: {
        ...theme.colors,
        foreground: "dark-foreground-sentinel",
        statusDanger: "dark-danger-sentinel",
      },
    });

    expect(css).toMatch(/\.bytemd-toolbar-icon-active,[\s\S]*?color: dark-foreground-sentinel;/);
    expect(css).toMatch(/\.bytemd-status-error \{[^}]*color: dark-danger-sentinel;/s);
  });
});
