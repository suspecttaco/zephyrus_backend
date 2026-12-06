import { HouseholdProjectionRunner } from "../../src/application/projections/household-projection-runner.js";
import type { IEventRepository } from "../../src/domain/repositories/event-repository.js";
import type { IHouseholdProjectionRepository } from "../../src/domain/repositories/household-projection-repository.js";
import type { UnitOfWork } from "../../src/application/unit-of-work.js";

class DormantProjectionRunner extends HouseholdProjectionRunner {
    override handle(): void {
        // Sin despertares: nadie espera esta proyeccion.
    }
}

// Para las pruebas que montan la app sobre PostgreSQL y vacian las tablas entre pruebas sin mirar la proyeccion:
// un lote en vuelo disparado por el bus competiria con el TRUNCATE (interbloqueo) o con el cierre de la conexion.
export function dormantProjection(repos: {
    eventRepository: IEventRepository;
    householdProjectionRepository: IHouseholdProjectionRepository;
    unitOfWork: UnitOfWork;
}): { projectionRunner: HouseholdProjectionRunner } {
    return {
        projectionRunner: new DormantProjectionRunner({
            events: repos.eventRepository,
            projection: repos.householdProjectionRepository,
            unitOfWork: repos.unitOfWork,
        }),
    };
}
