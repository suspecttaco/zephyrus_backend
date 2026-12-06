import type { GroupView, GroupViewCache } from "../../application/group-view-cache.js";
import type { CachedReader } from "./cached-reader.js";
import { balanceCodec, jsonCodec, ledgerCodec } from "./entity-codecs.js";
import type { Codec } from "./entity-codecs.js";
import { groupScope } from "./scopes.js";

const CODECS: Readonly<Record<GroupView, Codec<never>>> = {
    balance: balanceCodec as Codec<never>,
    ledger: ledgerCodec as Codec<never>,
    "net-balances": jsonCodec<never>(),
    debts: jsonCodec<never>(),
};

export class CachedGroupViewStore implements GroupViewCache {
    constructor(
        private readonly reader: CachedReader,
        private readonly ttlMs: number,
    ) {}

    read<T>(input: { groupId: string; view: GroupView }, load: () => Promise<T>): Promise<T> {
        return this.reader.read({
            entity: "view",
            // Mismo alcance que los reportes: las escrituras que cambian uno cambian el otro.
            scope: groupScope("rep", input.groupId),
            query: { view: input.view },
            ttlMs: this.ttlMs,
            codec: CODECS[input.view],
            load,
        });
    }
}
