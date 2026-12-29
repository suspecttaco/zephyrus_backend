import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";

const BASE = process.env.BASE_URL ?? `http://localhost:${process.env.PORT ?? "3000"}`;
const WS_URL = `${BASE.replace(/^http/, "ws")}/api/v1/ws`;
const WAIT_MS = 5000;
const QUIET_MS = 600;

interface Frame {
    type: string;
    data: Record<string, unknown>;
}

interface Session {
    id: string;
    token: string;
}

function check(label: string, condition: boolean, detail?: unknown): void {
    if (!condition) {
        throw new Error(`FAIL - ${label}${detail === undefined ? "" : `: ${JSON.stringify(detail)}`}`);
    }
    console.log(`ok   - ${label}`);
}

async function call(path: string, init: { method?: string; token?: string; body?: unknown } = {}): Promise<Response> {
    return fetch(`${BASE}/api/v1${path}`, {
        method: init.method ?? "GET",
        headers: {
            ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
            ...(init.body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
}

async function register(name: string): Promise<Session> {
    const response = await call("/auth/register", {
        method: "POST",
        body: { email: `rt-${randomUUID().slice(0, 8)}@example.test`, password: "Clave1234", name },
    });
    check(`registro de ${name}`, response.status === 201, response.status);
    const body = (await response.json()) as { user: { id: string }; accessToken: string };
    return { id: body.user.id, token: body.accessToken };
}

class Listener {
    readonly frames: Frame[] = [];
    private constructor(readonly ws: WebSocket) {
        ws.on("message", (data) => {
            this.frames.push(JSON.parse((data as Buffer).toString()) as Frame);
        });
    }

    static async open(token: string): Promise<Listener> {
        const ws = new WebSocket(WS_URL, ["bearer", token]);
        const listener = new Listener(ws);
        await new Promise<void>((resolve, reject) => {
            ws.once("open", () => {
                resolve();
            });
            ws.once("error", reject);
            ws.once("unexpected-response", (_req, response) => {
                reject(new Error(`handshake rejected with ${String(response.statusCode)}`));
            });
        });
        await listener.waitFor((frames) => frames.some((frame) => frame.type === "connection.ready"));
        return listener;
    }

    async waitFor(predicate: (frames: Frame[]) => boolean): Promise<void> {
        const deadline = Date.now() + WAIT_MS;
        while (!predicate(this.frames)) {
            if (Date.now() > deadline) throw new Error(`FAIL - timeout; frames: ${JSON.stringify(this.frames)}`);
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
    }

    types(): string[] {
        return this.frames.filter((frame) => frame.type !== "connection.ready").map((frame) => frame.type);
    }
}

async function rejectedStatus(headers: Record<string, string>, url = WS_URL): Promise<number> {
    const ws = new WebSocket(url, { headers });
    return await new Promise<number>((resolve, reject) => {
        ws.once("unexpected-response", (_req, response) => {
            response.resume();
            resolve(response.statusCode ?? 0);
        });
        ws.once("open", () => {
            ws.terminate();
            reject(new Error("FAIL - el canal acepto una conexion sin credencial valida"));
        });
        ws.once("error", () => undefined);
    });
}

async function main(): Promise<void> {
    const [ana, beto, carla] = [await register("Ana"), await register("Beto"), await register("Carla")];

    check("sin token el handshake responde 401", (await rejectedStatus({})) === 401);
    check(
        "el token en la query string no se acepta",
        (await rejectedStatus({}, `${WS_URL}?token=${ana.token}`)) === 401,
    );
    check("un token invalido responde 401", (await rejectedStatus({ authorization: "Bearer a.b.c" })) === 401);

    const groupResponse = await call("/grupohogares", { method: "POST", token: ana.token, body: { name: "Casa" } });
    check("el grupo se crea", groupResponse.status === 201, groupResponse.status);
    const groupId = ((await groupResponse.json()) as { id: string }).id;
    const invitation = await call(`/grupohogares/${groupId}/invitaciones`, {
        method: "POST",
        token: ana.token,
        body: { role: "MEMBER" },
    });
    check("ana invita al hogar", invitation.status === 201, invitation.status);
    const { code } = (await invitation.json()) as { code: string };
    const added = await call("/invitaciones/aceptar", { method: "POST", token: beto.token, body: { code } });
    check("beto se une al grupo", added.status === 200, added.status);
    const categories = await call("/categoriagastos?page=1&limit=1", { token: ana.token });
    const categoryId = ((await categories.json()) as { data: { id: string }[] }).data[0].id;

    const listeners = [
        await Listener.open(ana.token),
        await Listener.open(beto.token),
        await Listener.open(carla.token),
    ];
    const [forAna, forBeto, forCarla] = listeners;
    check(
        "los tres clientes reciben connection.ready",
        listeners.every((listener) => listener.frames.length === 1),
    );

    const expense = await call("/gastos", {
        method: "POST",
        token: ana.token,
        body: {
            groupId,
            categoryId,
            description: "Super",
            amountInCents: 1000,
            split: [
                { userId: ana.id, amountInCents: 600 },
                { userId: beto.id, amountInCents: 400 },
            ],
        },
    });
    check("el gasto se crea con 201", expense.status === 201, expense.status);

    for (const [name, listener] of [
        ["ana", forAna],
        ["beto", forBeto],
    ] as const) {
        await listener.waitFor((frames) => frames.length >= 3);
        check(
            `${name} recibe expense.created y balance.changed`,
            listener.types().join() === "expense.created,balance.changed",
            listener.types(),
        );
    }
    check(
        "expense.created lleva importe y pagador",
        forBeto.frames[1].data.amountInCents === 1000 && forBeto.frames[1].data.paidBy === ana.id,
        forBeto.frames[1].data,
    );

    await new Promise((resolve) => setTimeout(resolve, QUIET_MS));
    check("carla, ajena al grupo, no recibe eventos", forCarla.types().length === 0, forCarla.types());

    for (const listener of listeners) listener.ws.close();
}

main().then(
    () => {
        console.log("smoke realtime: todo en verde");
        process.exit(0);
    },
    (error: unknown) => {
        console.error(error instanceof Error ? error.message : error);
        process.exit(1);
    },
);
