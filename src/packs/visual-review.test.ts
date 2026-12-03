import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { reviewCapturedUi, reviewProductLook } from "./visual-review.shared";

describe("visual review pack", () => {
  test("a captured primary page with usable product chrome is verified", () => {
    expect(
      reviewCapturedUi({
        status: 200,
        body: '<html><title>Student todos</title><body><h1>Inbox</h1><label>Title</label><input placeholder="Add a todo"><button>Add</button></body></html>',
      }),
    ).toMatchObject({ status: "verified" });
  });

  test("a heading-only concept page fails visual review", () => {
    expect(
      reviewCapturedUi({
        status: 200,
        body: "<html><title>Student todos</title><body><h1>Inbox</h1></body></html>",
      }),
    ).toMatchObject({ status: "failed" });
  });

  test("a designed greeting page without form fields is verified", () => {
    const body = `<html><head><title>Hello</title><style>
      html, body { height: 100%; background: #ffffff; color: #1a1a1a; font-family: sans-serif; }
      body { display: flex; justify-content: center; align-items: center; min-height: 100vh; }
      .greeting { font-size: 2rem; }
    </style></head><body><main class="greeting">Hello</main></body></html>`;
    expect(reviewCapturedUi({ status: 200, body })).toMatchObject({ status: "verified" });
    expect(reviewProductLook({ status: 200, body })).toMatchObject({ status: "verified" });
  });

  test("health JSON shown as the page fails visual review", () => {
    expect(reviewCapturedUi({ status: 200, body: '{"ok":true}' })).toMatchObject({
      status: "failed",
    });
  });

  test("missing capture stays pending instead of pretending pixels shipped", () => {
    expect(reviewCapturedUi(null)).toMatchObject({ status: "pending" });
  });

  test("an empty or failed page fails visual review", () => {
    expect(reviewCapturedUi({ status: 500, body: "error" })).toMatchObject({ status: "failed" });
    expect(reviewCapturedUi({ status: 200, body: "   " })).toMatchObject({ status: "failed" });
  });

  test("labeled chrome without CSS fails the product baseline", () => {
    expect(
      reviewProductLook({
        status: 200,
        body: '<html><title>Student todos</title><body><h1>Inbox</h1><label>Title</label><input placeholder="Add a todo"><button>Add</button></body></html>',
      }),
    ).toMatchObject({
      status: "failed",
      detail: expect.stringContaining("real product look"),
    });
  });

  test("a one-rule stylesheet and a tiny SVG is still a localhost form", () => {
    expect(
      reviewProductLook({
        status: 200,
        body: '<html><head><style>body{font-family:sans-serif}</style></head><body><svg viewBox="0 0 8 8"><circle cx="4" cy="4" r="3"/></svg><label>Title</label><input><button>Add</button></body></html>',
      }),
    ).toMatchObject({ status: "failed" });
    expect(
      reviewProductLook({
        status: 200,
        body: '<html><head><style>body{font-family:sans-serif}</style></head><body><img alt="Hero" src="https://images.unsplash.com/photo-1"><label>Title</label><input><button>Add</button></body></html>',
      }),
    ).toMatchObject({ status: "failed" });
  });

  test("HTML baseline does not pretend to validate image loading", () => {
    expect(
      reviewProductLook({
        status: 200,
        body: '<html><head><style>body{margin:0;font-family:Georgia,serif;background:#111;color:#f4f0e6}header{padding:48px}main{padding:32px;max-width:40rem}label,input,button{font:inherit;display:block;margin-top:12px}button{background:#e8c07a;border:0;padding:12px 20px}</style></head><body><header><img alt="x" src="x"></header><main><label>Title <input placeholder="Note"></label><button>Save</button></main></body></html>',
      }),
    ).toMatchObject({
      status: "verified",
      detail: expect.stringContaining("independent browser review"),
    });
  });

  test("an optional empty picture does not force a decorative hero", () => {
    expect(
      reviewProductLook({
        status: 200,
        body: '<html><head><style>body{margin:0;font-family:Georgia,serif;background:#111;color:#f4f0e6}header{padding:48px}main{padding:32px;max-width:40rem}label,input,button{font:inherit;display:block;margin-top:12px}button{background:#e8c07a;border:0;padding:12px 20px}</style></head><body><header><picture></picture></header><main><label>Title <input placeholder="Note"></label><button>Save</button></main></body></html>',
      }),
    ).toMatchObject({ status: "verified" });
  });

  test("a styled utility needs neither photography nor a large graphic", () => {
    expect(
      reviewProductLook({
        status: 200,
        body: '<html><head><style>body{margin:0;font-family:Georgia,serif;background:#efe4cc;color:#1f2933}main{max-width:760px;margin:0 auto;padding:48px 20px}label,input,button{font:inherit;display:block;margin-top:12px}button{background:#0f766e;color:#fff;border:0;padding:13px 18px}</style></head><body><main><label>Task <input name="task"></label><button>Save todo</button></main></body></html>',
      }),
    ).toMatchObject({ status: "verified" });
  });

  test("a single main region does not require a separate header", () => {
    expect(
      reviewProductLook({
        status: 200,
        body: '<html><head><style>body{margin:0;font-family:Georgia,serif;background:#111;color:#f4f0e6}main{padding:32px;max-width:40rem}label,input,button{font:inherit;display:block;margin-top:12px}button{background:#e8c07a;border:0;padding:12px 20px}</style></head><body><img alt="Desk with a notebook" src="https://images.unsplash.com/photo-1484480974693-6ca0a78fb36b?w=1200"><main><label>Title <input placeholder="Note"></label><button>Save</button></main></body></html>',
      }),
    ).toMatchObject({ status: "verified" });
  });

  test("header, designed CSS, and photography or a large graphic passes product look", () => {
    expect(
      reviewProductLook({
        status: 200,
        body: '<html><head><style>body{margin:0;font-family:Georgia,serif;background:#111;color:#f4f0e6}header{padding:48px}main{padding:32px;max-width:40rem}label,input,button{font:inherit;display:block;margin-top:12px}button{background:#e8c07a;border:0;padding:12px 20px}</style></head><body><header><img alt="Desk with a notebook" src="https://images.unsplash.com/photo-1484480974693-6ca0a78fb36b?w=1200"></header><main><label>Title <input placeholder="Note"></label><button>Save</button></main></body></html>',
      }),
    ).toMatchObject({ status: "verified" });
    expect(
      reviewProductLook({
        status: 200,
        body: '<html><head><link rel="stylesheet" href="/app.css"></head><body><header><svg width="640" height="200" viewBox="0 0 640 200" role="img" aria-label="Mark"><rect width="640" height="200" fill="#1c1914"/></svg></header><main><label>Note</label><button>Save</button></main></body></html>',
      }),
    ).toMatchObject({ status: "verified" });
    expect(
      reviewProductLook({
        status: 200,
        body: '<html><head><style>body{margin:0;font-family:Georgia,serif;background:#111;color:#f4f0e6}header{padding:48px}main{padding:32px;max-width:40rem}label,input,button{font:inherit;display:block;margin-top:12px}button{background:#e8c07a;border:0;padding:12px 20px}</style></head><body><header><img alt="Sunlit desk with a paper checklist and coffee" src="/hero-driftlist.svg"></header><main><label>Title <input placeholder="Note"></label><button>Save</button></main></body></html>',
      }),
    ).toMatchObject({ status: "verified" });
  });

  test("a tiny brand SVG does not hide a later labeled hero SVG", () => {
    expect(
      reviewProductLook({
        status: 200,
        body: '<html><head><link rel="stylesheet" href="/app.css"></head><body><header><svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true"><circle r="12"/></svg></header><main><svg viewBox="0 0 600 300" role="img" aria-label="A focused workspace"><rect width="600" height="300"/></svg><label>Task <input></label><button>Add</button></main></body></html>',
      }),
    ).toMatchObject({ status: "verified" });
  });

  test("a labeled image wrapper can own a later large decorative SVG", () => {
    expect(
      reviewProductLook({
        status: 200,
        body: '<html><head><link rel="stylesheet" href="/app.css"></head><body><header><svg width="28" viewBox="0 0 32 32" aria-hidden="true"><circle r="12"/></svg></header><main><div role="img" aria-label="Illustration of a calm focused workspace"><svg viewBox="0 0 600 300" aria-hidden="true"><rect width="600" height="300"/></svg></div><label>Task <input></label><button>Add</button></main></body></html>',
      }),
    ).toMatchObject({ status: "verified" });
  });

  test("the implementation skill follows the design without a copyable stock skin", () => {
    const skill = readFileSync(
      new URL("./software-application.v1/skills/implementation.md", import.meta.url),
      "utf8",
    );
    expect(skill).toContain("Follow `docs/design.md`");
    expect(skill).toContain("Imagery is optional");
    expect(skill).not.toMatch(/```html|#[0-9a-f]{3,8}\b|font-family:|images.unsplash.com/i);
  });

  test.each([
    "<style>body{margin:0;font-family:system-ui;background:#eef;color:#223}.counter{display:grid;gap:16px;padding:32px;max-width:400px;margin:auto}button{padding:12px;background:#5577aa;color:white}</style>",
    '<link rel="stylesheet" href="/app.css">',
  ])(
    "a styled counter without a content landmark identifies the repair without blaming its CSS: %s",
    (styles) => {
      const content =
        '<div class="counter"><h1>Counter</h1><output>0</output><button>Add one</button><button>Reset</button></div>';
      const result = reviewProductLook({ status: 200, body: styles + content });
      expect(result.status).toBe("failed");
      expect(result.detail).toContain("semantic content region");
      expect(result.detail).toContain("<main>");
      expect(result.detail).not.toContain("Missing designed CSS");
      expect(
        reviewProductLook({ status: 200, body: styles + "<main>" + content + "</main>" }).status,
      ).toBe("verified");
    },
  );

  test("a content landmark without styles identifies only the missing CSS", () => {
    const result = reviewProductLook({
      status: 200,
      body: "<main><h1>Counter</h1><output>0</output><button>Add one</button><button>Reset</button></main>",
    });
    expect(result.status).toBe("failed");
    expect(result.detail).toContain("Missing designed CSS");
    expect(result.detail).not.toContain("Missing semantic content region");
  });

  test("a styled semantic main role passes without changing the chosen component structure", () => {
    expect(
      reviewProductLook({
        status: 200,
        body: '<link rel="stylesheet" href="/app.css"><div role="main"><h1>Incident queue</h1><button>Acknowledge incident</button></div>',
      }),
    ).toMatchObject({ status: "verified" });
  });

  test.each([
    "app-maker-checker.v1/skills/app-maker.md",
    "software-application.v1/skills/experience-design.md",
  ])("%s derives design from intent rather than literal style defaults", (path) => {
    const skill = readFileSync(new URL(`./${path}`, import.meta.url), "utf8");
    expect(skill).toContain("audience");
    expect(skill).toContain("constraints");
    expect(skill).not.toMatch(
      /#[0-9a-f]{3,8}\b|at least two supporting hues|photography or a large original graphic/i,
    );
  });
});
