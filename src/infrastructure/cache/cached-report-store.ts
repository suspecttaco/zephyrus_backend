import type { ReportCache } from "../../application/report-cache.js";
import type { ReportPeriod } from "../../application/report-period.js";
import type { CachedReader } from "./cached-reader.js";
import { jsonCodec } from "./entity-codecs.js";
import { groupScope } from "./scopes.js";

export class CachedReportStore implements ReportCache {
    constructor(
        private readonly reader: CachedReader,
        private readonly ttlMs: number,
    ) {}

    read<T>(input: { groupId: string; report: string; period: ReportPeriod }, load: () => Promise<T>): Promise<T> {
        return this.reader.read({
            entity: "report",
            scope: groupScope("rep", input.groupId),
            query: { report: input.report, from: input.period.from, to: input.period.to },
            ttlMs: this.ttlMs,
            codec: jsonCodec<T>(),
            load,
        });
    }
}
