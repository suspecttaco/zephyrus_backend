// Se carga con --import en el servidor real: el reloj de Date arranca en E2E_FIXED_NOW y sigue avanzando en tiempo real.
const fixedNow = process.env.E2E_FIXED_NOW;

if (fixedNow !== undefined) {
    const RealDate = Date;
    const offset = RealDate.parse(fixedNow) - RealDate.now();
    const shiftedNow = (): number => RealDate.now() + offset;

    // Un Proxy conserva `Date()` sin `new`, `instanceof` y los métodos estáticos.
    globalThis.Date = new Proxy(RealDate, {
        construct: (target, args: unknown[], newTarget) =>
            Reflect.construct(target, args.length === 0 ? [shiftedNow()] : args, newTarget) as object,
        apply: () => new RealDate(shiftedNow()).toString(),
        get: (target, property, receiver) =>
            property === "now" ? shiftedNow : (Reflect.get(target, property, receiver) as unknown),
    });
}
