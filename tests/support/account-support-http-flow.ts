import { randomUUID } from "node:crypto";
import { HOUR, IDENTITY, NEW_EMAIL, withSupportWorld } from "./account-support-world.js";

export type Observe = (method: string, path: string, status: number) => void;

// Pasa por cada respuesta que documentan las rutas de soporte.
export async function supportHttpFlow(observe: Observe = () => undefined): Promise<void> {
    await withSupportWorld(async (world) => {
        const { rig, ana, asAdmin, link, change, confirm, cancelByToken, sweep, tokenTo, tokenFor } = world;
        const users = "/api/v1/soporte/usuarios";
        const requests = "/api/v1/soporte/solicitudes";
        const record = (method: string, path: string, reply: { status: number }) => {
            observe(method, path, reply.status);
        };
        const linked = async () => {
            const reply = await link();
            record("POST", `${users}/${ana.id}/enlace-contrasena`, reply);
            return reply;
        };
        const changed = async (extra: Record<string, unknown> = {}) => {
            const reply = await change(ana, extra);
            record("POST", `${users}/${ana.id}/cambio-correo`, reply);
            return reply;
        };
        const remove = async (id: unknown) => {
            const path = `/soporte/solicitudes/${String(id)}`;
            record("DELETE", `${requests}/${String(id)}`, await asAdmin("DELETE", path));
        };
        const own = async (method: "GET" | "DELETE") => {
            const reply = await rig.call(method, "/auth/email-change", undefined, await tokenFor(ana));
            record(method, "/api/v1/auth/email-change", reply);
        };

        const missing = randomUUID();
        record("GET", `${users}/${ana.id}`, await asAdmin("GET", `/soporte/usuarios/${ana.id}`));
        record(
            "POST",
            `${users}/${missing}/enlace-contrasena`,
            await asAdmin("POST", `/soporte/usuarios/${missing}/enlace-contrasena`, IDENTITY),
        );
        record(
            "POST",
            `${users}/${missing}/cambio-correo`,
            await asAdmin("POST", `/soporte/usuarios/${missing}/cambio-correo`, { ...IDENTITY, newEmail: NEW_EMAIL }),
        );
        const sent = await linked();
        await linked();
        await sweep();
        await remove(sent.body.id);
        await changed({ newEmail: "ana@example.test" });
        const first = await changed();
        await changed();
        await remove(first.body.id);
        rig.clock.advance(1);
        await changed();
        await sweep();
        const token = tokenTo(NEW_EMAIL);
        record("POST", "/api/v1/auth/email-change/confirm", await confirm(token));
        await sweep();
        await own("GET");
        const cancelToken = tokenTo("ana@example.test");
        record("POST", "/api/v1/auth/email-change/cancel", await cancelByToken(cancelToken));
        record("POST", "/api/v1/auth/email-change/cancel", await cancelByToken(cancelToken));
        record("POST", "/api/v1/auth/email-change/confirm", await confirm(token));
        rig.clock.advance(1);
        await changed();
        await changed();
        await own("DELETE");
        record("GET", requests, await asAdmin("GET", "/soporte/solicitudes"));
        rig.clock.advance(31 * 24 * HOUR);
        await changed();
        await sweep();
        const taken = tokenTo(NEW_EMAIL);
        await rig.addUser({ verified: true, email: NEW_EMAIL });
        record("POST", "/api/v1/auth/email-change/confirm", await confirm(taken));
        for (let index = 0; index < 3; index += 1) {
            const created = await changed({ newEmail: `otro${String(index)}@example.test` });
            if (created.status === 201) await remove(created.body.id);
        }
        for (let index = 0; index < 12; index += 1) {
            record("POST", "/api/v1/auth/email-change/confirm", await confirm("x".repeat(43)));
            record("POST", "/api/v1/auth/email-change/cancel", await cancelByToken("x".repeat(43)));
        }
    });
    await withSupportWorld(
        async ({ ana, link, change }) => {
            observe("POST", `/api/v1/soporte/usuarios/${ana.id}/enlace-contrasena`, (await link()).status);
            observe("POST", `/api/v1/soporte/usuarios/${ana.id}/cambio-correo`, (await change()).status);
        },
        { overrides: { accountSupport: {} } },
    );
}
