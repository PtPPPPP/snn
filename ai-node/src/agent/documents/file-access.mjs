import { pdfParser } from "./parsers/pdf-parser.mjs";
import { docxParser } from "./parsers/docx-parser.mjs";
import { xlsxParser } from "./parsers/xlsx-parser.mjs";
import { TEXT_EXTENSIONS } from "../../../../shared/agent-files.mjs";

export { TEXT_EXTENSIONS };

const PARSERS = new Map([
  [pdfParser.id, pdfParser],
  [docxParser.id, docxParser],
  [xlsxParser.id, xlsxParser],
]);

export function createDefaultDocumentParserRegistry() {
  return {
    get: (id) => PARSERS.get(id),
    has: (id) => PARSERS.has(id),
    list: () => Object.freeze([...PARSERS.values()]),
  };
}

export const ACCESS_MODES = Object.freeze({
  textRead: "text-read",
  documentExtract: "document-extract",
  unsupported: "unsupported",
});

function extensionOf(name) {
  return /\.([a-z0-9]+)$/i.exec(typeof name === "string" ? name : "")?.[1]?.toLowerCase() ?? "";
}

/**
 * Deterministically classify one server manifest entry into an access mode.
 * Registered document extensions route to parsers first, then server-sniffed plain text.
 */
export function classifyFileAccess(entry, registry = createDefaultDocumentParserRegistry()) {
  const extension = extensionOf(entry?.originalName);
  if (extension !== "" && registry.get(extension)) return ACCESS_MODES.documentExtract;
  if (entry?.kind === "text") return extension === "" || TEXT_EXTENSIONS.has(extension) ? ACCESS_MODES.textRead : ACCESS_MODES.unsupported;
  return ACCESS_MODES.unsupported;
}

export function manifestFileKind(entry) {
  if (entry?.kind === "text") return "text";
  const extension = extensionOf(entry?.originalName);
  return extension === "" ? "binary" : extension;
}
