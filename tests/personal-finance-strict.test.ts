import { test } from "node:test";
import assert from "node:assert/strict";
import { personalWorld } from "./support/personal-finance-world.js";
import type { PersonalWorld } from "./support/personal-finance-world.js";

interface Problem {
    status: number;
    code: string;
    details: { field: string; message: string }[];
    text: string;
}

async function problem(response: Response): Promise<Problem> {
    const text = await response.text();
    const parsed = JSON.parse(text) as { error: { code: string; details?: { field: string; message: string }[] } };
    return { status: response.status, code: parsed.error.code, details: parsed.error.details ?? [], text };
}

async function withWorld(run: (world: PersonalWorld) => Promise<void>): Promise<void> {
    const world = await personalWorld();
    try {
        await run(world);
    } finally {
        await world.app.close();
    }
}

async function footprint(world: PersonalWorld): Promise<string> {
    const accounts = await (await world.app.api("/accounts")).text();
    const movements = await (await world.app.api(`/accounts/${world.ids.account}/movements`)).text();
    const strangers = await (await world.app.api("/accounts", { token: world.stranger.token })).text();
    return JSON.stringify([accounts, movements, strangers]);
}

const MASS = [
    "id",
    "userId",
    "balanceInCents",
    "availableCreditInCents",
    "createdAt",
    "updatedAt",
    "deletedAt",
    "role",
    "status",
];

interface Write {
    name: string;
    method: string;
    path: (world: PersonalWorld) => string;
    valid: (world: PersonalWorld) => Record<string, unknown>;
    required: string[];
    wrongType: [string, unknown][];
}

const WRITES: Write[] = [
    {
        name: "POST /accounts",
        method: "POST",
        path: () => "/accounts",
        valid: () => ({ name: "Nueva", type: "CASH" }),
        required: ["name", "type"],
        wrongType: [
            ["name", 7],
            ["type", "OTHER"],
            ["creditLimitInCents", "100"],
            ["cutOffDay", 32],
            ["paymentDueDays", 29],
            ["paymentDueDays", "7"],
        ],
    },
    {
        name: "PUT /accounts/{id}",
        method: "PUT",
        path: (world) => `/accounts/${world.ids.account}`,
        valid: () => ({ name: "Renombrada" }),
        required: ["name"],
        wrongType: [
            ["name", ""],
            ["type", "OTHER"],
            ["creditLimitInCents", 0],
            ["cutOffDay", 0],
            ["paymentDueDays", 0],
            ["paymentDueDays", 1.5],
        ],
    },
    {
        name: "POST movements",
        method: "POST",
        path: (world) => `/accounts/${world.ids.account}/movements`,
        valid: () => ({ type: "INCOME", amountInCents: 100, description: "Extra" }),
        required: ["type", "amountInCents", "description"],
        wrongType: [
            ["type", "REFUND"],
            ["amountInCents", "5"],
            ["description", 7],
            ["category", "LUXURY"],
            ["destinationAccountId", "no-es-uuid"],
            ["date", "2026-11-05"],
        ],
    },
    {
        name: "PUT movement",
        method: "PUT",
        path: (world) => `/accounts/${world.ids.account}/movements/${world.ids.movement}`,
        valid: (world) => ({
            type: "INCOME",
            amountInCents: 10_000,
            accountId: world.ids.account,
            description: "Nomina",
            date: "2026-11-05T10:00:00.000Z",
        }),
        required: ["type", "amountInCents", "accountId", "description", "date"],
        wrongType: [
            ["type", "REFUND"],
            ["amountInCents", 1.5],
            ["accountId", "no-es-uuid"],
            ["description", 7],
            ["date", "ayer"],
        ],
    },
];

void test("una clave desconocida, también anidada en la intención de asignación masiva, da 400 con su nombre y no cambia nada", async () => {
    await withWorld(async (world) => {
        const before = await footprint(world);
        for (const write of WRITES) {
            for (const key of ["zzExtra", ...MASS]) {
                const body = { ...write.valid(world), [key]: "valor-centinela" };
                if (key in write.valid(world)) continue;
                const seen = await problem(await world.app.api(write.path(world), { method: write.method, body }));
                assert.equal(seen.status, 400, `${write.name} ${key}`);
                assert.equal(seen.code, "invalid_request");
                assert.ok(
                    seen.details.some((detail) => detail.field === key && detail.message === "Unknown field."),
                    `${write.name} ${key}`,
                );
                assert.ok(!seen.text.includes("valor-centinela"), `${write.name} ${key}: eco del valor`);
            }
        }
        assert.equal(await footprint(world), before);
    });
});

void test("un campo omitido se informa por su nombre y un cuerpo vacío o ausente da 400", async () => {
    await withWorld(async (world) => {
        const before = await footprint(world);
        for (const write of WRITES) {
            for (const field of write.required) {
                const body = Object.fromEntries(Object.entries(write.valid(world)).filter(([key]) => key !== field));
                const seen = await problem(await world.app.api(write.path(world), { method: write.method, body }));
                assert.equal(seen.status, 400, `${write.name} sin ${field}`);
                assert.ok(
                    seen.details.some(
                        (detail) => detail.field === field && ["Required.", "Invalid value."].includes(detail.message),
                    ),
                    `${write.name} sin ${field}`,
                );
            }
            for (const options of [{ body: {} }, {}]) {
                const seen = await problem(
                    await world.app.api(write.path(world), { method: write.method, ...options }),
                );
                assert.equal(seen.status, 400, write.name);
                assert.ok(seen.details.length > 0, write.name);
            }
        }
        assert.equal(await footprint(world), before);
    });
});

void test("un tipo, enum o formato incompatible da 400 con el nombre del campo", async () => {
    await withWorld(async (world) => {
        const before = await footprint(world);
        for (const write of WRITES) {
            for (const [field, value] of write.wrongType) {
                const body = { ...write.valid(world), [field]: value };
                const seen = await problem(await world.app.api(write.path(world), { method: write.method, body }));
                assert.equal(seen.status, 400, `${write.name} ${field}`);
                assert.ok(
                    seen.details.some((detail) => detail.field === field),
                    `${write.name} ${field}`,
                );
            }
        }
        assert.equal(await footprint(world), before);
    });
});

void test("un cuerpo que no es objeto o es JSON inválido da 400 sin error del servidor", async () => {
    await withWorld(async (world) => {
        for (const write of WRITES) {
            for (const rawBody of ["[]", '"x"', "123", "null", "{"]) {
                const response = await world.app.api(write.path(world), { method: write.method, rawBody });
                assert.equal(response.status, 400, `${write.name} ${rawBody}`);
                await response.arrayBuffer();
            }
        }
        const cancel = await world.app.api(`/installment-purchases/${world.ids.purchase}/cancel`, {
            method: "POST",
            body: { reason: "x" },
        });
        assert.equal(cancel.status, 400);
        const allowed = await world.app.api(`/installment-purchases/${world.ids.purchase}/cancel`, { method: "POST" });
        assert.equal(allowed.status, 200);
    });
});

void test("una consulta desconocida, repetida o anidada da 400 en las once operaciones, incluidos DELETE y cancel", async () => {
    await withWorld(async (world) => {
        const movements = `/accounts/${world.ids.account}/movements`;
        const targets: [string, string][] = [
            ["GET", "/accounts"],
            ["POST", "/accounts"],
            ["GET", `/accounts/${world.ids.account}`],
            ["PUT", `/accounts/${world.ids.account}`],
            ["DELETE", `/accounts/${world.ids.account}`],
            ["GET", movements],
            ["POST", movements],
            ["GET", `${movements}/${world.ids.movement}`],
            ["PUT", `${movements}/${world.ids.movement}`],
            ["DELETE", `${movements}/${world.ids.movement}`],
            ["POST", `/installment-purchases/${world.ids.purchase}/cancel`],
        ];
        const before = await footprint(world);
        for (const [method, path] of targets) {
            for (const query of ["zzExtra=1", "page=1&page=2", "a[b]=1"]) {
                const response = await world.app.api(`${path}?${query}`, { method, body: undefined });
                assert.equal(response.status, 400, `${method} ${path}?${query}`);
                await response.arrayBuffer();
            }
        }
        assert.equal(await footprint(world), before);
    });
});

void test("los detalles se recortan a 20 y no repiten los valores enviados", async () => {
    await withWorld(async (world) => {
        const many = Object.fromEntries(
            Array.from({ length: 40 }, (_, index) => [`extra${String(index)}`, "centinela-9f3a"]),
        );
        const seen = await problem(await world.app.api("/accounts", { method: "POST", body: { ...many } }));
        assert.equal(seen.status, 400);
        assert.ok(seen.details.length <= 20);
        assert.ok(!seen.text.includes("centinela-9f3a"));
    });
});

void test("los cuerpos que la validación manual aceptaba siguen siendo válidos, con las diferencias documentadas", async () => {
    await withWorld(async (world) => {
        const movements = `/accounts/${world.ids.account}/movements`;
        const valid: [string, Record<string, unknown>][] = [
            ["/accounts", { name: "Con crédito", type: "CREDIT", creditLimitInCents: 5000, cutOffDay: 15 }],
            [
                "/accounts",
                { name: "Con plazo", type: "CREDIT", creditLimitInCents: 5000, cutOffDay: 15, paymentDueDays: 20 },
            ],
            ["/accounts", { name: "Plazo nulo", type: "CREDIT", creditLimitInCents: 5000, paymentDueDays: null }],
            ["/accounts", { name: "Corte nulo", type: "DEBIT", cutOffDay: null, creditLimitInCents: null }],
            [
                movements,
                {
                    type: "EXPENSE",
                    amountInCents: 5,
                    description: "",
                    category: null,
                    destinationAccountId: null,
                    date: null,
                },
            ],
            [
                movements,
                { type: "INCOME", amountInCents: 5, description: "Con fecha", date: "2026-11-05T10:00:00-06:00" },
            ],
        ];
        for (const [path, body] of valid) {
            const response = await world.app.api(path, { method: "POST", body });
            assert.equal(response.status, 201, `${path} ${JSON.stringify(body)}`);
            await response.arrayBuffer();
        }
        const dateOnly = await world.app.api(movements, {
            method: "POST",
            body: { type: "INCOME", amountInCents: 5, description: "Solo dia", date: "2026-11-05" },
        });
        assert.equal(dateOnly.status, 400);
        const badDestination = await world.app.api(movements, {
            method: "POST",
            body: { type: "TRANSFER", amountInCents: 5, description: "x", destinationAccountId: "no-es-uuid" },
        });
        assert.equal(badDestination.status, 400);
    });
});
