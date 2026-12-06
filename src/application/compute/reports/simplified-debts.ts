import type { ComputeInput, ComputeOutput } from "../../compute-pool.js";
import { simplifyDebts } from "../../debt-simplification.js";
import { compareIds } from "./shared.js";

export function simplifiedDebts({
    nets,
}: ComputeInput<"reports.simplified-debts">): ComputeOutput<"reports.simplified-debts"> {
    const nodes = nets
        .map(({ userId, netInCents }) => ({ userId, netInCents }))
        .sort((a, b) => b.netInCents - a.netInCents || compareIds(a.userId, b.userId));
    // Entrada ordenada por id: los empates por monto dependen solo de los ids, igual que en GET /grupos/:id/deudas.
    const byId = [...nets].sort((a, b) => compareIds(a.userId, b.userId));
    const edges = simplifyDebts(byId.map(({ userId, netInCents }) => ({ userId, net: netInCents }))).sort(
        (a, b) =>
            b.amountInCents - a.amountInCents ||
            compareIds(a.debtorId, b.debtorId) ||
            compareIds(a.creditorId, b.creditorId),
    );
    let totalTransferInCents = 0;
    for (const edge of edges) totalTransferInCents += edge.amountInCents;
    return { nodes, edges, totalTransferInCents, transferCount: edges.length, settled: edges.length === 0 };
}
