import type { ComputeInput } from "../compute-pool.js";

export function fail({ message }: ComputeInput<"diagnostic.fail">): never {
    throw new Error(message);
}
