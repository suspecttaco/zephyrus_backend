import type { EntityManager } from "typeorm";

// Los disparadores de solo inserción admiten anonimizar únicamente mientras este ajuste, local a la transacción, está activo.
export async function withErasureWindow(manager: EntityManager, work: () => Promise<void>): Promise<void> {
    const set = (value: "on" | "off") =>
        manager
            .createQueryBuilder()
            .select(`set_config('zephyrus.erasure', '${value}', true)`, "value")
            .fromDummy()
            .getRawOne();
    await set("on");
    await work();
    await set("off");
}
