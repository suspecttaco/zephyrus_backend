import { UserRole } from "../../src/domain/enums.js";
import type { Mailer } from "../../src/application/mailer.js";
import { allEntries } from "./audit-log.js";
import { HOUR, withSupportWorld } from "./account-support-world.js";

// Recorre una solicitud por cada desenlace y devuelve las entradas de bitácora que dejaron.
export async function supportLifecycle() {
    let down = false;
    const texts: string[] = [];
    const mailer: Mailer = {
        driver: "memory",
        send: (mail) => {
            if (down) return Promise.reject(new Error("proveedor caído"));
            texts.push(mail.text);
            return Promise.resolve();
        },
    };
    let entries: Awaited<ReturnType<typeof allEntries>> = [];
    await withSupportWorld(
        async ({ rig, link, change, confirm, sweep, asAdmin }) => {
            down = true;
            await link();
            await sweep();
            rig.clock.advance(HOUR);
            await sweep();
            down = false;
            const first = await change();
            await asAdmin("DELETE", `/soporte/solicitudes/${String(first.body.id)}`);
            rig.clock.advance(1);
            await change();
            await sweep();
            await confirm(rig.tokenOf(texts.at(-1) ?? ""));
            await sweep();
            rig.clock.advance(24 * HOUR);
            await sweep();
            const other = await rig.addUser({ verified: true, role: UserRole.MEMBER });
            await change(other, { newEmail: "tercero@example.test" });
            await sweep();
            await rig.repos.userRepository.save(other.withRole(UserRole.SYSTEM_ADMIN));
            await confirm(rig.tokenOf(texts.at(-1) ?? ""));
            entries = await allEntries(rig.repos.auditLogRepository);
        },
        { mailer },
    );
    return entries.map((stored) => stored.entry).filter((entry) => entry.action.startsWith("user.support_"));
}
