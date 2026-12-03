import { useEffect, useMemo, useRef } from "react";
import { View } from "react-native";
import type { PluginTheme } from "@openkals/plugin";
import type { BytemdPlugin } from "bytemd";
import { Editor, Viewer } from "bytemd";
import gfm from "@bytemd/plugin-gfm";
import mermaid from "@bytemd/plugin-mermaid";
import { BYTEMD_CSS } from "./factory-wiki-bytemd-css";
import {
  wikiByteMdEditorMode,
  wikiByteMdKind,
  wikiMountMinHeight,
  type WikiViewMode,
} from "./factory-wiki-mode.shared";
import { wikiThemeCss } from "./factory-wiki-theme.shared";

const CSS_ID = "factory-wiki-bytemd-css";
const THEME_ID = "factory-wiki-bytemd-theme";

interface ByteMdMount {
  $set: (props: {
    value?: string;
    plugins?: BytemdPlugin[];
    mode?: "split" | "tab" | "auto";
  }) => void;
  $on: (event: "change", handler: (event: { detail: { value: string } }) => void) => () => void;
  $destroy: () => void;
}

interface ByteMdCtor {
  new (options: {
    target: HTMLElement;
    props: {
      value: string;
      plugins: BytemdPlugin[];
      mode?: "split" | "tab" | "auto";
    };
  }): ByteMdMount;
}

export function WikiByteMd({
  theme,
  value,
  editable,
  compact,
  viewMode,
  onChange,
  previewMinHeight,
}: {
  theme: PluginTheme;
  value: string;
  editable: boolean;
  compact: boolean;
  viewMode: WikiViewMode;
  onChange?: (value: string) => void;
  previewMinHeight?: number;
}) {
  const hostRef = useRef<HTMLElement | null>(null);
  const instanceRef = useRef<ByteMdMount | null>(null);
  const emittedRef = useRef(value);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const plugins = useMemo(() => wikiPlugins(), []);
  const kind = wikiByteMdKind({ editable, mode: viewMode });
  const editorMode = wikiByteMdEditorMode(viewMode);
  const preview = kind === "viewer";

  useEffect(() => {
    injectCss(theme);
  }, [theme]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) {
      return;
    }
    const Ctor = kind === "editor" ? editorCtor() : viewerCtor();
    if (!Ctor) {
      return;
    }
    host.classList.add("factory-wiki-bytemd");
    host.classList.toggle("factory-wiki-bytemd-preview", preview);
    host.classList.toggle("factory-wiki-bytemd-edit", !preview);
    host.replaceChildren();
    const instance = new Ctor({
      target: host,
      props:
        kind === "editor"
          ? { value: emittedRef.current, plugins, mode: editorMode }
          : { value: emittedRef.current, plugins },
    });
    instanceRef.current = instance;
    const clearOverlayOwnership = kind === "editor" ? ownWikiOverlays(host) : () => {};
    const off =
      kind === "editor"
        ? instance.$on("change", (event) => {
            emittedRef.current = event.detail.value;
            onChangeRef.current?.(event.detail.value);
          })
        : () => {};
    return () => {
      clearOverlayOwnership();
      off();
      instanceRef.current = null;
      instance.$destroy();
    };
  }, [kind, plugins, editorMode, preview]);

  useEffect(() => {
    if (value === emittedRef.current) {
      return;
    }
    emittedRef.current = value;
    instanceRef.current?.$set({ value });
  }, [value]);

  return (
    <View
      collapsable={false}
      ref={(node) => {
        hostRef.current = htmlElement(node);
      }}
      style={{
        width: "100%",
        minHeight:
          preview && previewMinHeight !== undefined
            ? previewMinHeight
            : wikiMountMinHeight({ preview, compact }),
      }}
    />
  );
}

/** ByteMD delegates tooltip creation. Its Tippy reference attachment is a vendor
 * seam covered by the actual Chromium overlay regression, not a global listener. */
function ownWikiOverlays(host: HTMLElement): () => void {
  let active = true;
  const mark = (event: Event) => {
    if (!(event.target instanceof Element)) return;
    const reference = event.target.closest(".bytemd-tippy");
    if (!(reference instanceof HTMLElement) || !host.contains(reference)) return;
    queueMicrotask(() => {
      if (!active || !host.isConnected || !host.contains(reference)) return;
      const instance = (reference as HTMLElement & { _tippy?: { popper?: HTMLElement } })._tippy;
      if (instance?.popper instanceof HTMLElement) {
        instance.popper.setAttribute("data-factory-wiki-overlay", "true");
      }
    });
  };
  const events = ["mouseover", "focusin", "click"];
  events.forEach((name) => host.addEventListener(name, mark));
  return () => {
    active = false;
    events.forEach((name) => host.removeEventListener(name, mark));
  };
}

function htmlElement(node: unknown): HTMLElement | null {
  if (typeof HTMLElement === "undefined" || node === null) {
    return null;
  }
  if (node instanceof HTMLElement) {
    return node;
  }
  return null;
}

function wikiPlugins(): BytemdPlugin[] {
  return [
    gfm(),
    mermaid({ startOnLoad: false, theme: "neutral" }),
    {
      // Wiki headings follow interface settings; remove old or authored display
      // markers after sanitized rendering. Code keeps its separate data role.
      viewerEffect({ markdownBody }) {
        markdownBody.querySelectorAll("h1, h2").forEach((heading) => {
          heading.removeAttribute("data-pdisplay");
        });
        markdownBody.querySelectorAll("pre, code, kbd").forEach((code) => {
          code.setAttribute("data-pmono", "true");
        });
      },
      editorEffect({ editor }) {
        editor.getWrapperElement().setAttribute("data-pmono", "true");
      },
    },
  ];
}

function editorCtor(): ByteMdCtor | null {
  return isByteMdCtor(Editor) ? Editor : null;
}

function viewerCtor(): ByteMdCtor | null {
  return isByteMdCtor(Viewer) ? Viewer : null;
}

function isByteMdCtor(value: unknown): value is ByteMdCtor {
  return typeof value === "function";
}

function injectCss(theme: PluginTheme): void {
  upsertStyle(CSS_ID, BYTEMD_CSS);
  upsertStyle(THEME_ID, wikiThemeCss(theme));
}

function upsertStyle(id: string, css: string): void {
  const existing = document.getElementById(id);
  if (existing) {
    existing.textContent = css;
    return;
  }
  const style = document.createElement("style");
  style.id = id;
  style.textContent = css;
  document.head.appendChild(style);
}
