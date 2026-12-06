import type { RecordedResponse } from "./openapi-contract.js";

export interface ResponseRecorder {
    responses: RecordedResponse[];
    stop: () => void;
}

// Registra cada respuesta de la API que pasa por fetch, sea cual sea el escenario que la provoque.
export function recordResponses(): ResponseRecorder {
    const original = globalThis.fetch;
    const responses: RecordedResponse[] = [];
    globalThis.fetch = async (input, init) => {
        const response = await original(input, init);
        const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
        if (url.hostname === "127.0.0.1" && url.pathname.startsWith("/api/v1")) {
            const copy = response.clone();
            const contentType = copy.headers.get("content-type") ?? "";
            let body: unknown = null;
            if (contentType.includes("json")) body = await copy.json();
            else await copy.arrayBuffer();
            responses.push({
                method: init?.method ?? "GET",
                path: `${url.pathname}${url.search}`,
                status: response.status,
                headers: response.headers,
                body,
            });
        }
        return response;
    };
    return {
        responses,
        stop: () => {
            globalThis.fetch = original;
        },
    };
}
