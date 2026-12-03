import { parentPort } from "node:worker_threads";
import { PDFDocument } from "pdf-lib";
import { unzipSync } from "fflate";
import { SaxesParser } from "saxes";

const MAX_XML_BYTES = 8 * 1024 * 1024;
function xml(
  source: Uint8Array,
  onOpen: (tag: {
    local: string;
    uri: string;
    attributes: Record<string, { local: string; value: string; uri: string }>;
  }) => void,
) {
  let root: { local: string; uri: string } | null = null;
  const parser = new SaxesParser({ xmlns: true });
  parser.on("doctype", () => {
    throw new Error("Document types are not supported.");
  });
  parser.on("error", (error) => {
    throw error;
  });
  parser.on("opentag", (tag) => {
    root ??= { local: tag.local, uri: tag.uri };
    onOpen(tag);
  });
  parser.write(new TextDecoder("utf-8", { fatal: true }).decode(source)).close();
  if (!root) throw new Error("The document part has no root element.");
  return root as { local: string; uri: string };
}
function word(bytes: Uint8Array) {
  const wanted = new Set(["[Content_Types].xml", "_rels/.rels", "word/document.xml"]),
    seen = new Set<string>();
  let count = 0,
    total = 0;
  const files = unzipSync(bytes, {
    filter(entry) {
      if (
        ++count > 2048 ||
        entry.originalSize > MAX_XML_BYTES ||
        (total += entry.originalSize) > 32 * 1024 * 1024 ||
        seen.has(entry.name)
      )
        throw new Error("The document archive exceeds the verification limits.");
      seen.add(entry.name);
      return wanted.has(entry.name);
    },
  });
  const content = files["[Content_Types].xml"],
    relations = files["_rels/.rels"],
    document = files["word/document.xml"];
  if (!content || !relations || !document)
    throw new Error("The required Word document parts are missing.");
  let contentType = false,
    mainRelation = false,
    documentRoot = false,
    body = false,
    first = true;
  const attributes = (tag: {
    attributes: Record<string, { local: string; value: string; uri: string }>;
  }) =>
    Object.fromEntries(
      Object.values(tag.attributes)
        .filter((attribute) => attribute.uri === "")
        .map((attribute) => [attribute.local, attribute.value]),
    );
  const typesRoot = xml(content, (tag) => {
    const attrs = attributes(tag);
    if (
      tag.local === "Override" &&
      attrs.PartName === "/word/document.xml" &&
      attrs.ContentType ===
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"
    )
      contentType = true;
  });
  const relationRoot = xml(relations, (tag) => {
    const attrs = attributes(tag);
    if (
      tag.local === "Relationship" &&
      (attrs.Type ?? "").endsWith("/officeDocument") &&
      ["word/document.xml", "/word/document.xml"].includes(attrs.Target ?? "") &&
      attrs.TargetMode !== "External"
    )
      mainRelation = true;
  });
  xml(document, (tag) => {
    const main = [
      "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
      "http://purl.oclc.org/ooxml/wordprocessingml/main",
    ].includes(tag.uri);
    if (first) {
      documentRoot = main && tag.local === "document";
      first = false;
    }
    if (main && tag.local === "body") body = true;
  });
  if (
    typesRoot.local !== "Types" ||
    typesRoot.uri !== "http://schemas.openxmlformats.org/package/2006/content-types" ||
    relationRoot.local !== "Relationships" ||
    relationRoot.uri !== "http://schemas.openxmlformats.org/package/2006/relationships" ||
    !contentType ||
    !mainRelation ||
    !documentRoot ||
    !body
  )
    throw new Error("The Word document structure is incomplete.");
  return "Word document structure verified.";
}
async function pdf(bytes: Uint8Array) {
  const header = Buffer.from(bytes.subarray(0, 1024)).toString("latin1"),
    tail = Buffer.from(bytes.subarray(Math.max(0, bytes.length - 2048))).toString("latin1");
  if (!/%PDF-[12]\.\d/.test(header) || !tail.includes("%%EOF"))
    throw new Error("The PDF header or end marker is missing.");
  const document = await PDFDocument.load(bytes, {
    updateMetadata: false,
    throwOnInvalidObject: true,
  });
  const pages = document.getPages();
  if (
    pages.length === 0 ||
    pages.some(
      (page) =>
        !Number.isFinite(page.getWidth()) ||
        !Number.isFinite(page.getHeight()) ||
        page.getWidth() <= 0 ||
        page.getHeight() <= 0,
    )
  )
    throw new Error("The PDF has no readable pages.");
  return `PDF structure verified (${pages.length} ${pages.length === 1 ? "page" : "pages"}).`;
}
parentPort?.once("message", async (input: { format: "pdf" | "word"; bytes: Uint8Array }) => {
  try {
    const detail = input.format === "pdf" ? await pdf(input.bytes) : word(input.bytes);
    parentPort!.postMessage({ ok: true, detail });
  } catch {
    parentPort!.postMessage({
      ok: false,
      message: `This file could not be verified as a ${input.format === "pdf" ? "PDF" : "Word"} document.`,
    });
  }
});
