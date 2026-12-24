import type { IGroupMembershipRepository } from "../../domain/repositories/group-membership-repository.js";
import { log } from "../logging/logger.js";
import type { Audience, RealtimeConnection, RealtimeMessage } from "./realtime-types.js";

// Sin el contenido del mensaje: lleva datos del hogar.
function reportFailure(what: string, type: string): void {
    log.warn("realtime_warning", { what, type });
}

export class RealtimeHub {
    private readonly byUser = new Map<string, Set<RealtimeConnection>>();

    constructor(private readonly memberships: Pick<IGroupMembershipRepository, "find" | "findByGroup">) {}

    add(connection: RealtimeConnection): () => void {
        let connections = this.byUser.get(connection.userId);
        if (!connections) {
            connections = new Set();
            this.byUser.set(connection.userId, connections);
        }
        connections.add(connection);
        return () => {
            const current = this.byUser.get(connection.userId);
            if (!current) return;
            current.delete(connection);
            if (current.size === 0) this.byUser.delete(connection.userId);
        };
    }

    countFor(userId: string): number {
        return this.byUser.get(userId)?.size ?? 0;
    }

    size(): number {
        let total = 0;
        for (const connections of this.byUser.values()) total += connections.size;
        return total;
    }

    // Sin conexiones no hay nada que calcular: quien deriva mensajes costosos lo consulta antes.
    async hasAudience(audience: Audience): Promise<boolean> {
        if (this.byUser.size === 0) return false;
        const users = await this.resolveUsers(audience);
        return users.some((userId) => this.countFor(userId) > 0);
    }

    // Nunca lanza: la entrega es posterior al commit y no puede afectar a la operación que la originó.
    async publish(audience: Audience, message: RealtimeMessage): Promise<void> {
        try {
            if (this.byUser.size === 0) return;
            const users = await this.resolveUsers(audience);
            const payload = JSON.stringify(message);
            for (const userId of users) {
                for (const connection of [...(this.byUser.get(userId) ?? [])]) {
                    try {
                        connection.send(payload);
                    } catch {
                        reportFailure("delivery_failed", message.type);
                    }
                }
            }
        } catch {
            reportFailure("publish_failed", message.type);
        }
    }

    disconnectToken(tokenId: string): void {
        for (const connections of [...this.byUser.values()]) {
            for (const connection of [...connections]) {
                if (connection.tokenId === tokenId) connection.close(4401, "token no longer valid");
            }
        }
    }

    disconnectUser(userId: string): void {
        for (const connection of [...(this.byUser.get(userId) ?? [])]) {
            connection.close(4401, "token no longer valid");
        }
    }

    closeAll(code: number, reason: string): void {
        for (const connections of [...this.byUser.values()]) {
            for (const connection of [...connections]) connection.close(code, reason);
        }
    }

    // La pertenencia se consulta al emitir: un miembro retirado deja de recibir sin reconectar.
    private async resolveUsers(audience: Audience): Promise<string[]> {
        if (audience.kind === "user") return [audience.userId];
        const memberships = await this.memberships.findByGroup(audience.groupId);
        return memberships.map((membership) => membership.userId);
    }
}
