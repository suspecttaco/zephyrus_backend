import type { DocumentRenderers } from "../../../application/compute/document-renderers.js";
import { renderPdf } from "./pdf-renderer.js";
import { renderXlsx } from "./xlsx-renderer.js";

export function createDocumentRenderers(): DocumentRenderers {
    return { xlsx: renderXlsx, pdf: renderPdf };
}
