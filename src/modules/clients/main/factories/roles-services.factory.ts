import { DeleteClientUseCase } from '@modules/clients/application/use-cases/delete-client.usecase'
import { FindClientUseCase } from '@modules/clients/application/use-cases/find-client.usecase'
import { FindClientByLegalIdUseCase } from '@modules/clients/application/use-cases/find-client-by-legal-id.usecase'
import { GetAllClientUseCase } from '@modules/clients/application/use-cases/get-all-clients.usecase'
import { GetClientByIdUseCase } from '@modules/clients/application/use-cases/get-client-by-id.usecase'
import { ListClientsUseCase } from '@modules/clients/application/use-cases/list-clients.usecase'
import { SetClientStatusUseCase } from '@modules/clients/application/use-cases/set-client-status.usecase'
import { UpdateClientUseCase } from '@modules/clients/application/use-cases/update-client.usecase'

import { MigrationFolder } from '../../../../shared/infrastructure/db/sequelize/migrations/umzug.config'
import { getTenantName } from '../../../../shared/utils/tenant.utils'
import { CreateClientUseCase } from '../../application/use-cases/clients.usecase'
import { SequelizeClientsRepository } from '../../infrastructure/repositories/sequelize.controller.repository'

const clientsRepository = new SequelizeClientsRepository(MigrationFolder.Public)

export const ClientsServices = {
    create: new CreateClientUseCase(clientsRepository),
    getAll: new GetAllClientUseCase(clientsRepository),
    findById: new FindClientUseCase(clientsRepository),
    findByLegalId: new FindClientByLegalIdUseCase(clientsRepository)
}

/** Casos de uso de gestión de clientes, ligados a un tenant (aislamiento por esquema). */
export const ClientServicesTenantFactory = (tenant: string) => {
    const rolesRepository = new SequelizeClientsRepository(getTenantName(tenant))

    return {
        create: new CreateClientUseCase(rolesRepository),
        getAll: new GetAllClientUseCase(rolesRepository),
        findById: new FindClientUseCase(rolesRepository),
        findByLegalId: new FindClientByLegalIdUseCase(rolesRepository),
        list: new ListClientsUseCase(rolesRepository),
        getOne: new GetClientByIdUseCase(rolesRepository),
        update: new UpdateClientUseCase(rolesRepository),
        setStatus: new SetClientStatusUseCase(rolesRepository),
        remove: new DeleteClientUseCase(rolesRepository)
    }
}
