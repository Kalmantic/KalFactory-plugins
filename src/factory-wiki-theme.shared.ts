import type { PluginTheme } from "@openkals/plugin";
import { factoryTypography } from "./factory-typography.client";
import { wikiTypography } from "./factory-wiki-typography.client";

export function wikiThemeCss(theme: PluginTheme): string {
  const typography = factoryTypography(theme);
  const fonts = wikiTypography(theme);
  const size = typography.size(14);
  const ui = typography.ui.fontFamily ?? "inherit";
  const data = typography.data.fontFamily ?? "inherit";
  return `
.factory-wiki-bytemd .bytemd {
  height: 420px;
  color: ${theme.colors.foreground};
  background-color: ${theme.colors.surface1};
  border: none;
  border-radius: 8px;
  overflow: hidden;
}
.factory-wiki-bytemd-preview {
  min-height: 0;
}
.factory-wiki-bytemd-preview .markdown-body {
  padding: 0;
  max-width: none;
  background: transparent;
}
.factory-wiki-bytemd .bytemd-toolbar,
.factory-wiki-bytemd .bytemd-status,
.factory-wiki-bytemd .bytemd-sidebar {
  background-color: ${theme.colors.surface0};
  border-color: transparent;
  color: ${theme.colors.foregroundMuted};
}
.factory-wiki-bytemd .bytemd-toolbar {
  border-bottom: none;
}
.factory-wiki-bytemd .bytemd-status {
  border-top: none;
}
.factory-wiki-bytemd .bytemd-toolbar-right {
  display: none;
}
.factory-wiki-bytemd .bytemd-toolbar-icon:hover,
.factory-wiki-bytemd .bytemd-dropdown-item:hover,
.factory-wiki-bytemd .bytemd-toc-active {
  background-color: ${theme.colors.surface1};
}
.factory-wiki-bytemd .bytemd-toolbar-tab-active,
.factory-wiki-bytemd .bytemd-toolbar-icon-active,
.factory-wiki-bytemd .bytemd-sidebar-close:hover,
.factory-wiki-bytemd .bytemd-toc-active,
.factory-wiki-bytemd .bytemd-status-right span:hover {
  color: ${theme.colors.foreground};
}
.factory-wiki-bytemd .bytemd-toolbar-tab-active {
  font-weight: 600;
}
.factory-wiki-bytemd .bytemd-status-error {
  color: ${theme.colors.statusDanger};
}
.factory-wiki-bytemd .CodeMirror {
  background: ${theme.colors.surface1};
  color: ${theme.colors.foreground};
}
.factory-wiki-bytemd .CodeMirror,
.factory-wiki-bytemd .markdown-body code,
.factory-wiki-bytemd .markdown-body pre,
.factory-wiki-bytemd .markdown-body kbd {
  font-family: ${data};
}
.factory-wiki-bytemd .CodeMirror-gutters {
  background: ${theme.colors.surface0};
  border-color: transparent;
}
.factory-wiki-bytemd .CodeMirror-cursor {
  border-left-color: ${theme.colors.foreground};
}
.factory-wiki-bytemd .markdown-body {
  color: ${theme.colors.foreground};
  background: transparent;
  font-family: ${ui};
  font-size: ${fonts.body.fontSize}px;
  line-height: ${fonts.body.lineHeight}px;
  font-weight: ${fonts.body.fontWeight};
  overflow-wrap: anywhere;
}
.factory-wiki-bytemd .markdown-body h1,
.factory-wiki-bytemd .markdown-body h2 {
  font-weight: ${fonts.pageTitle.fontWeight};
  border-bottom: none;
  margin-top: 1.35em;
  margin-bottom: 0.6em;
  padding-bottom: 0;
}
.factory-wiki-bytemd .markdown-body h1 {
  font-family: ${fonts.pageTitle.fontFamily ?? "inherit"};
  font-size: ${fonts.pageTitle.fontSize}px;
  line-height: ${fonts.pageTitle.lineHeight}px;
}
.factory-wiki-bytemd .markdown-body h2 {
  font-family: ${fonts.contentHeading.fontFamily ?? "inherit"};
  font-size: ${fonts.contentHeading.fontSize}px;
  line-height: ${fonts.contentHeading.lineHeight}px;
}
.factory-wiki-bytemd .markdown-body h3,
.factory-wiki-bytemd .markdown-body h4,
.factory-wiki-bytemd .markdown-body h5,
.factory-wiki-bytemd .markdown-body h6 {
  font-family: ${ui};
  font-size: ${fonts.sectionTitle.fontSize}px;
  line-height: ${fonts.sectionTitle.lineHeight}px;
  font-weight: ${fonts.sectionTitle.fontWeight};
}
.factory-wiki-bytemd .markdown-body p,
.factory-wiki-bytemd .markdown-body ul,
.factory-wiki-bytemd .markdown-body ol {
  margin-bottom: 1.2em;
}
.factory-wiki-bytemd .markdown-body pre,
.factory-wiki-bytemd .markdown-body blockquote {
  background: ${theme.colors.surface1};
  border-radius: 8px;
  border-color: ${theme.colors.border};
}
.factory-wiki-bytemd .markdown-body table {
  display: block;
  max-width: 100%;
  overflow-x: auto;
}
.factory-wiki-bytemd .markdown-body th,
.factory-wiki-bytemd .markdown-body td {
  border: none;
  padding: 8px 20px 8px 0;
  text-align: left;
  min-width: 130px;
  max-width: 250px;
  vertical-align: top;
}
.factory-wiki-bytemd .markdown-body th {
  color: ${theme.colors.foreground};
  font-weight: 500;
}
.factory-wiki-bytemd .markdown-body td {
  color: ${theme.colors.foregroundMuted};
  font-size: ${size * 0.9}px;
}
.factory-wiki-bytemd .markdown-body .contains-task-list {
  list-style: none;
  padding-left: 0;
}
.factory-wiki-bytemd .markdown-body .task-list-item {
  margin-top: 0.55em;
}
.factory-wiki-bytemd .markdown-body blockquote {
  margin: 24px 0;
  padding: 16px;
  border-left: none;
  color: ${theme.colors.foregroundMuted};
}
.factory-wiki-bytemd .markdown-body blockquote p:last-child {
  margin-bottom: 0;
}
.factory-wiki-bytemd .markdown-body tr {
  background: transparent;
}
.factory-wiki-bytemd .markdown-body tr:nth-child(2n) {
  background: ${theme.colors.surface1};
}
.factory-wiki-bytemd .markdown-body img {
  max-width: 100%;
  background: transparent;
  border-radius: 8px;
}
.factory-wiki-bytemd .markdown-body a {
  color: ${theme.colors.foreground};
  text-decoration: underline;
  text-decoration-thickness: 1px;
  text-underline-offset: 2px;
}
.factory-wiki-bytemd .bytemd-preview {
  background: ${theme.colors.surface0};
}
.factory-wiki-bytemd .bytemd-split .bytemd-preview {
  border-left: none;
}
[data-factory-wiki-overlay] .tippy-box {
  color: ${theme.colors.foreground};
  background-color: ${theme.colors.surface0};
  font-family: ${ui};
  font-size: ${typography.size(12)}px;
  border: 1px solid ${theme.colors.border};
  border-radius: 8px;
  box-shadow: 0 4px 14px color-mix(in srgb, ${theme.colors.foreground} 8%, transparent);
}
[data-factory-wiki-overlay] .tippy-arrow {
  color: ${theme.colors.surface0};
}
[data-factory-wiki-overlay] .bytemd-dropdown-item:hover {
  background-color: ${theme.colors.surface1};
}
[data-factory-wiki-overlay] .bytemd-dropdown {
  color: ${theme.colors.foreground};
  font-family: ${ui};
  font-size: ${typography.size(14)}px;
}
[data-factory-wiki-overlay] .bytemd-dropdown-title {
  color: ${theme.colors.foregroundMuted};
  border-color: ${theme.colors.border};
}
[data-factory-wiki-overlay] .bytemd-dropdown-item-title {
  color: ${theme.colors.foreground};
}
`;
}
