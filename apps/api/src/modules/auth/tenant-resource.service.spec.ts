import { ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import type { TenantContext } from './tenant-context';
import { TenantResourceService } from './tenant-resource.service';

const user = { userId: 'user-1', companyId: 'company-1', role: 'admin', status: 'active' } as const;

function setup(
  options: {
    user?: typeof user | undefined;
    current?: { method: string; path: string; correlationId: string } | undefined;
    tenantFind?: unknown;
    systemFind?: unknown;
    omitDelegate?: boolean;
  } = {},
) {
  const tenantSite = {
    findFirst: jest.fn().mockResolvedValue(options.tenantFind ?? null),
    findUnique: jest.fn(),
  };
  const systemSite = {
    findFirst: jest.fn(),
    findUnique: jest.fn().mockResolvedValue(options.systemFind ?? null),
  };
  const tenantPrisma = options.omitDelegate
    ? {}
    : { site: tenantSite, shift: tenantSite, invitation: tenantSite };
  const systemPrisma = {
    site: systemSite,
    shift: systemSite,
    invitation: systemSite,
  };
  const context = {
    user: 'user' in options ? options.user : user,
    current: options.current,
  } as unknown as TenantContext;
  const service = new TenantResourceService(
    { tenantPrisma, systemPrisma } as unknown as PrismaService,
    context,
  );
  return { service, tenantSite, systemSite };
}

describe('TenantResourceService', () => {
  afterEach(() => jest.restoreAllMocks());

  it('exige un contexto autenticado', async () => {
    const { service } = setup({ user: undefined });

    await expect(service.findOwnedOrThrow('Site', 'site-1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('rechaza modelos que no son del tenant', async () => {
    const { service } = setup();

    await expect(service.findOwnedOrThrow('Ghost', 'x')).rejects.toThrow(
      'Modelo tenant no registrado: Ghost',
    );
  });

  it('devuelve el recurso cuando pertenece a la empresa del usuario', async () => {
    const { service, systemSite } = setup({ tenantFind: { id: 'site-1' } });

    await expect(service.findOwnedOrThrow('Site', 'site-1')).resolves.toEqual({ id: 'site-1' });
    expect(systemSite.findUnique).not.toHaveBeenCalled();
  });

  it('un recurso inexistente responde 404 sin registrar nada', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { service } = setup({ systemFind: null });

    await expect(service.findOwnedOrThrow('Site', 'site-404')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(error).not.toHaveBeenCalled();
  });

  it('un recurso directo de otra empresa responde 404 y deja registro del intento', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { service } = setup({
      systemFind: { companyId: 'company-2' },
      current: { method: 'GET', path: '/sites/site-2', correlationId: 'corr-1' },
    });

    await expect(service.findOwnedOrThrow('Site', 'site-2')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({
        targetCompanyId: 'company-2',
        endpoint: 'GET /sites/site-2',
        correlationId: 'corr-1',
      }),
    );
  });

  it('sin contexto de petición registra el endpoint como desconocido', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { service } = setup({ systemFind: { companyId: 'company-2' } });

    await expect(service.findOwnedOrThrow('Site', 'site-2')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ endpoint: 'unknown unknown' }));
  });

  it('un recurso indirecto se verifica por la empresa de su relación', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { service, systemSite } = setup({ systemFind: { user: { companyId: 'company-9' } } });

    await expect(service.findOwnedOrThrow('Invitation', 'inv-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(systemSite.findUnique).toHaveBeenCalledWith({
      where: { id: 'inv-1' },
      select: { user: { select: { companyId: true } } },
    });
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ targetCompanyId: 'company-9' }));
  });

  it('un recurso indirecto sin relación legible no registra un acceso ajeno', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { service } = setup({ systemFind: { user: 'no-es-objeto' } });

    await expect(service.findOwnedOrThrow('Invitation', 'inv-2')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(error).not.toHaveBeenCalled();
  });

  it('un modelo sin delegado de la empresa se rechaza', async () => {
    const { service } = setup({ omitDelegate: true });

    await expect(service.findOwnedOrThrow('Site', 'site-1')).rejects.toThrow(
      'Modelo tenant no registrado: site',
    );
  });
});
