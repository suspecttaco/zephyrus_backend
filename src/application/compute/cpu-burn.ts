import type { ComputeInput, ComputeOutput } from "../compute-pool.js";

const MODULUS = 1_000_000_007;

export function cpuBurn({ iterations }: ComputeInput<"diagnostic.cpu-burn">): ComputeOutput<"diagnostic.cpu-burn"> {
    let checksum = 0;
    for (let index = 0; index < iterations; index += 1) {
        checksum = (checksum * 31 + index) % MODULUS;
    }
    return { checksum };
}
