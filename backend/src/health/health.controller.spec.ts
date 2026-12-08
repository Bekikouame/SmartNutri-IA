// En ESM, Jest n'expose plus l'objet global « jest » : il doit etre importe
// explicitement. Les fonctions describe/it/expect restent, elles, globales.
import { jest } from '@jest/globals';
import { Test, type TestingModule } from '@nestjs/testing';
import type { HealthResponseDto } from './dto/health-response.dto.js';
import { HealthController } from './health.controller.js';
import { HealthService } from './health.service.js';

/**
 * Tests unitaires du controleur de supervision.
 *
 * Le service est remplace par un double : on verifie ici le role du
 * controleur, c'est-a-dire qu'il delegue et qu'il ne transforme pas la
 * reponse. La logique du service est testee separement.
 */
describe('HealthController', () => {
  let controller: HealthController;
  let healthServiceMock: { getHealth: ReturnType<typeof createGetHealthMock> };

  const expectedResponse: HealthResponseDto = {
    status: 'ok',
    service: 'smartnutri-backend',
    version: '0.1.0',
    uptimeSeconds: 42,
    timestamp: '2026-12-07T18:30:00.000Z',
    dependencies: { database: 'ok' },
  };

  /** Fabrique le double de `HealthService.getHealth`, type de facon stricte. */
  const createGetHealthMock = () => jest.fn<() => Promise<HealthResponseDto>>();

  beforeEach(async () => {
    healthServiceMock = {
      getHealth: createGetHealthMock().mockResolvedValue(expectedResponse),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [{ provide: HealthService, useValue: healthServiceMock }],
    }).compile();

    controller = moduleRef.get<HealthController>(HealthController);
  });

  it('est correctement instancie', () => {
    expect(controller).toBeDefined();
  });

  it('delegue au service et renvoie sa reponse sans la modifier', async () => {
    await expect(controller.getHealth()).resolves.toEqual(expectedResponse);
    expect(healthServiceMock.getHealth).toHaveBeenCalledTimes(1);
  });

  it('propage un statut degrade sans le reinterpreter', async () => {
    healthServiceMock.getHealth.mockResolvedValue({
      ...expectedResponse,
      status: 'degraded',
      dependencies: { database: 'degraded' },
    });

    expect((await controller.getHealth()).status).toBe('degraded');
  });

  it('propage un statut en erreur lorsque la base est injoignable', async () => {
    healthServiceMock.getHealth.mockResolvedValue({
      ...expectedResponse,
      status: 'error',
      dependencies: { database: 'error' },
    });

    expect((await controller.getHealth()).status).toBe('error');
  });
});
