import { expect, test } from "vitest";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { zipSync, strToU8 } from "fflate";
import { verifyCoworkerFormat } from "./document-format.server";

export function wordFixture(body = "A real coworker report") {
  return zipSync({
    "[Content_Types].xml": strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    ),
    "_rels/.rels": strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    ),
    "word/document.xml": strToU8(
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${body}</w:t></w:r></w:p><w:sectPr/></w:body></w:document>`,
    ),
  });
}
test("Markdown must be nonempty UTF-8 text rather than renamed binary bytes", async () => {
  expect(
    await verifyCoworkerFormat("markdown", Buffer.from("# Results\n\nChecked **evidence**.")),
  ).toMatchObject({ state: "verified" });
  for (const value of [Buffer.alloc(0), Buffer.from(" \n"), Buffer.from([0x50, 0x4b, 0, 255])])
    expect(await verifyCoworkerFormat("markdown", value)).toMatchObject({ state: "invalid" });
});
test("a genuine PDF with a real page verifies through the isolated parser", async () => {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  document.addPage().drawText("Verified coworker report", { font });
  expect(await verifyCoworkerFormat("pdf", await document.save())).toEqual({
    state: "verified",
    message: null,
  });
});
test.each(["A fake renamed PDF", "%PDF-1.7\nNot a document\n%%EOF"])(
  "a PDF label and markers do not establish document structure: %s",
  async (value) => {
    expect(await verifyCoworkerFormat("pdf", Buffer.from(value))).toMatchObject({
      state: "invalid",
    });
  },
);
test("a genuine Word package verifies while renamed ZIPs and malformed XML do not", async () => {
  expect(await verifyCoworkerFormat("word", wordFixture())).toEqual({
    state: "verified",
    message: null,
  });
  expect(
    await verifyCoworkerFormat("word", zipSync({ "report.txt": strToU8("Renamed ZIP") })),
  ).toMatchObject({ state: "invalid" });
  expect(await verifyCoworkerFormat("word", wordFixture("Bad <XML"))).toMatchObject({
    state: "invalid",
  });
});
test("unbounded ZIP metadata is rejected before decompression", async () => {
  const bytes = wordFixture();
  const modified = bytes.slice();
  const view = new DataView(modified.buffer, modified.byteOffset, modified.byteLength);
  let changed = false;
  for (let index = 0; index < modified.length - 28; index++)
    if (view.getUint32(index, true) === 0x02014b50) {
      view.setUint32(index + 24, 0xffffffff, true);
      changed = true;
      break;
    }
  expect(changed).toBe(true);
  expect(await verifyCoworkerFormat("word", modified)).toMatchObject({ state: "invalid" });
});
