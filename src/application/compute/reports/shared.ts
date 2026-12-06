export function compareIds(left: string, right: string): number {
    if (left === right) return 0;
    return left < right ? -1 : 1;
}

export function percentOf(part: number, total: number): number {
    return total === 0 ? 0 : Math.round(((part * 100) / total) * 100) / 100;
}

// Math.round deja -0 en negativos cercanos a cero; deepEqual estricto y JSON no lo distinguirían igual.
export function roundHalfUp(value: number): number {
    return Math.round(value) + 0;
}

export function roundTo2(value: number): number {
    return Math.round(value * 100) / 100 + 0;
}
