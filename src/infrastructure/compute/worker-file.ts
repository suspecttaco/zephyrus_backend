// El hilo hereda el cargador de tsx en dev y en pruebas (.ts) y corre JavaScript compilado en dist/ (.js):
// se reutiliza la extensión del módulo que lo importa.
export function resolveWorkerFile(moduleUrl: string = import.meta.url): URL {
    const extension = new URL(moduleUrl).pathname.endsWith(".ts") ? ".ts" : ".js";
    return new URL(`./worker-entry${extension}`, moduleUrl);
}
