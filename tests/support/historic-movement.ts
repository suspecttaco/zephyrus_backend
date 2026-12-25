import { Movement } from "../../src/domain/entities/movement.js";

// Solo la migracion marca movimientos; las pruebas necesitan fabricar uno como los que ella deja.
export const billedAtCutOff = (movement: Movement): Movement =>
    Object.assign(Object.create(Movement.prototype) as Movement, movement, { billedAtCutOff: true });
