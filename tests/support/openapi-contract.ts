import { Ajv } from "ajv";
import type { ValidateFunction } from "ajv";
import addFormats from "ajv-formats";
import type { OpenApiDocument } from "../../src/presentation/openapi/openapi.js";

type Json = Record<string, unknown>;

export interface RecordedResponse {
    method: string;
    path: string;
    status: number;
    headers: Headers;
    body: unknown;
}

export interface ValidatedOperation {
    key: string;
    status: string;
}

const API_PREFIX = "/api/v1";
const HEADERS_REQUIRED_BY_STATUS: Record<number, string> = { 405: "allow", 429: "retry-after" };

export class ContractError extends Error {}

function describe(response: RecordedResponse): string {
    return `${response.method.toUpperCase()} ${response.path} -> ${String(response.status)}`;
}

export function createContractValidator(doc: OpenApiDocument) {
    const ajv = new Ajv({ strict: false, allErrors: true });
    addFormats.default(ajv);
    const compiled = new Map<string, ValidateFunction>();
    const templates = Object.keys(doc.paths).map((template) => ({
        template,
        regex: new RegExp(`^${template.replace(/\{[^}]+\}/g, "[^/]+")}$`),
        params: (template.match(/\{/g) ?? []).length,
    }));

    const deref = (node: Json | undefined): Json | undefined => {
        if (node && typeof node.$ref === "string") {
            return node.$ref
                .replace(/^#\//, "")
                .split("/")
                .reduce<Json | undefined>(
                    (current, part) => current?.[part] as Json | undefined,
                    doc as unknown as Json,
                );
        }
        return node;
    };

    const resolveTemplate = (path: string): string | undefined => {
        const pathname = path.split("?")[0];
        if (!pathname.startsWith(API_PREFIX)) return undefined;
        const relative = pathname.slice(API_PREFIX.length) || "/";
        return templates
            .filter((entry) => entry.regex.test(relative))
            .sort((left, right) => left.params - right.params)[0]?.template;
    };

    const schemaValidator = (cacheKey: string, schema: Json): ValidateFunction => {
        let validate = compiled.get(cacheKey);
        if (!validate) {
            validate = ajv.compile({ ...schema, components: doc.components });
            compiled.set(cacheKey, validate);
        }
        return validate;
    };

    const validateUndocumentedMethod = (
        response: RecordedResponse,
        template: string,
        item: Record<string, Json | undefined>,
    ): ValidatedOperation => {
        if (response.status !== 405) throw new ContractError(`${describe(response)}: método no documentado`);
        const allow = response.headers.get("allow");
        if (!allow) throw new ContractError(`${describe(response)}: falta la cabecera Allow`);
        for (const method of allow.split(",").map((entry) => entry.trim().toLowerCase())) {
            if (method !== "head" && method !== "options" && !item[method]) {
                throw new ContractError(`${describe(response)}: Allow anuncia ${method} sin operación documentada`);
            }
        }
        const schema = (deref({ $ref: "#/components/responses/MethodNotAllowed" })?.content as Record<string, Json>)[
            "application/json"
        ].schema as Json;
        const validate = schemaValidator("405", schema);
        if (!validate(response.body)) {
            throw new ContractError(
                `${describe(response)}: el cuerpo no cumple el esquema ${ajv.errorsText(validate.errors)}`,
            );
        }
        return { key: `405 ${template}`, status: "405" };
    };

    return {
        validate(response: RecordedResponse): ValidatedOperation {
            const template = resolveTemplate(response.path);
            if (!template) throw new ContractError(`${describe(response)}: ruta no documentada`);
            const item = doc.paths[template] as Record<string, Json | undefined>;
            const operation = item[response.method.toLowerCase()];
            if (!operation) return validateUndocumentedMethod(response, template, item);
            const key = `${response.method.toUpperCase()} ${template}`;
            const responses = operation.responses as Record<string, Json>;
            const status = String(response.status);
            const declared =
                status in responses ? responses[status] : response.status >= 500 ? responses.default : undefined;
            const spec = deref(declared);
            if (!spec) throw new ContractError(`${describe(response)}: estado no declarado`);

            if (!response.headers.get("x-request-id")) {
                throw new ContractError(`${describe(response)}: falta la cabecera X-Request-Id`);
            }
            for (const [name, rawHeaderSpec] of Object.entries((spec.headers ?? {}) as Record<string, Json>)) {
                const headerSpec = deref(rawHeaderSpec) ?? rawHeaderSpec;
                const value = response.headers.get(name);
                if (value === null) {
                    if (HEADERS_REQUIRED_BY_STATUS[response.status] === name.toLowerCase()) {
                        throw new ContractError(`${describe(response)}: falta la cabecera ${name}`);
                    }
                    continue;
                }
                const headerSchema = headerSpec.schema as Json;
                const coerced = headerSchema.type === "integer" ? Number(value) : value;
                if (!schemaValidator(`${key} ${status} h:${name}`, headerSchema)(coerced)) {
                    throw new ContractError(`${describe(response)}: cabecera ${name} inválida (${value})`);
                }
            }

            const content = spec.content as Record<string, Json> | undefined;
            if (!content) {
                if (response.body !== null && response.body !== undefined && response.body !== "") {
                    throw new ContractError(`${describe(response)}: el estado no declara cuerpo`);
                }
                return { key, status };
            }
            const contentType = response.headers.get("content-type") ?? "";
            const json = content["application/json"] as Json | undefined;
            if (json && contentType.includes("json")) {
                const validate = schemaValidator(`${key} ${status}`, json.schema as Json);
                if (!validate(response.body)) {
                    throw new ContractError(
                        `${describe(response)}: el cuerpo no cumple el esquema ${ajv.errorsText(validate.errors)}`,
                    );
                }
                return { key, status };
            }
            const declaredType = Object.keys(content).find((type) => contentType.startsWith(type));
            if (!declaredType) {
                throw new ContractError(
                    `${describe(response)}: content-type ${contentType} no declarado (${Object.keys(content).join(", ")})`,
                );
            }
            return { key, status };
        },
    };
}
