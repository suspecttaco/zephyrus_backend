import type { ComputeInput, ComputeOutput } from "../compute-pool.js";

export function echo({ value }: ComputeInput<"diagnostic.echo">): ComputeOutput<"diagnostic.echo"> {
    return { value };
}
