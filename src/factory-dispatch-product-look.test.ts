import { describe, expect, test } from "vitest";
import { reviewHostProductLook } from "./factory-dispatch.server";

const styledProductPage = {
  status: 200,
  body: `<html><head><style>
    body { margin: 0; font-family: system-ui; background: #f7f7f5; color: #20201e; }
    main { max-width: 48rem; margin: 0 auto; padding: 3rem 1.5rem; display: grid; gap: 1rem; }
    label, input, button { font: inherit; }
    button { background: #205c46; color: white; border: 0; padding: 0.75rem 1rem; }
  </style></head><body><main><label>Task <input name="task"></label><button>Save task</button></main></body></html>`,
};

describe("host product-look delivery gate", () => {
  test("does not verify styled HTML without a host Chrome screenshot", () => {
    expect(
      reviewHostProductLook({ pageProof: styledProductPage, screenshotCaptured: false }),
    ).toMatchObject({
      status: "failed",
      detail: expect.stringContaining("host Chrome screenshot"),
    });
  });

  test("applies the HTML baseline after the host Chrome screenshot exists", () => {
    expect(
      reviewHostProductLook({ pageProof: styledProductPage, screenshotCaptured: true }),
    ).toMatchObject({ status: "verified" });
  });
});
