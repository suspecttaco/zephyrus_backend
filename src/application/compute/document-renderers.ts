import type { ExecutiveDocument } from "./reports/executive-document.js";

export interface DocumentRenderers {
    xlsx(document: ExecutiveDocument): Promise<Uint8Array>;
    pdf(document: ExecutiveDocument): Promise<Uint8Array>;
}
