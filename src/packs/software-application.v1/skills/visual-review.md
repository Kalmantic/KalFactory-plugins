# Visual review

Review the running app in a real browser. HTTP 200 on `/health` is not visual proof.
Inspect both a wide desktop viewport and a compact mobile viewport. Complete the primary interaction through the rendered controls, reload to observe the persisted result, and inspect at least one empty or error state. Capture screenshots with their viewport sizes.
Look at the screens a stranger with the named job would use: the designed layout, labeled fields, working primary control, empty and error chrome, and CSS (a `<style>` block or stylesheet).
Compare the screens to the original goal and documented design rationale. Inspect audience fit, hierarchy, density, contrast, focus, compact composition, and purposeful color. A coherent UI that solves the wrong job fails. Tie findings to observed defects, not personal style preferences; imagery and hero sections are optional.
Reject a blank shell, a generic form that is not the designed journey, a concept piece, an error page, unlabeled decoration, unstyled default-browser chrome, or a health JSON body shown as the product UI.
Name the maker host when the page claims the job is done and the capture does not show it.
If a browser is unavailable, return `visual_inspection_unavailable` as blocking. Do not accept from source, tests, or HTTP bodies alone.

A visible ## Checklist is already on the docs/ page this station owns. Tick items as they land. Do not hide it under .openfactory. Keep that section when you write the page.

When the work is done, the last message is exactly this object: `{"verdict":"accept","blocking":[]}` or this object: `{"verdict":"reject","blocking":["…"]}`. A markdown-fenced copy of that same object is accepted. No extra keys.
