import type { PluginTheme } from "@openkals/plugin";
import { createElement } from "react";

/** Only document navigation opts in; other Wiki controls retain their focus contract. */
export function WikiNavigationStyle({
  theme,
  platform,
}: {
  theme: PluginTheme;
  platform: "ios" | "android" | "web";
}) {
  if (platform !== "web") return null;
  const control =
    '[data-testid="factory-wiki-document-navigation"] :is([data-testid^="factory-wiki-nav-"], [data-testid="factory-wiki-all-documents"])';
  return createElement(
    "style",
    { "data-factory-wiki-navigation-style": "true" },
    `${control} {
  outline: none;
}
${control}:hover {
  background-color: ${theme.colors.surface1};
}
${control}:focus-visible {
  outline: 2px solid ${theme.colors.foregroundMuted};
  outline-offset: 2px;
}`,
  );
}
