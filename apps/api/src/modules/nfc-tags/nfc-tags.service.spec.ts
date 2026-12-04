import type { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env';
import { NotFoundException, ConflictException, Logger } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { NfcTagsService } from './nfc-tags.service';
import { aesCbc, aesCmac, deriveTagKey, truncateMac } from './secure/crypto';
import type { PrismaService } from '../prisma/prisma.service';
import type { TenantResourceService } from '../auth/tenant-resource.service';
import type { AuthenticatedUser } from '../auth/auth.types';

const uid = '04DE5F1EACC040';
const master = Buffer.alloc(16);
const admin: AuthenticatedUser = { userId: 'u', companyId: 'c', role: 'admin', status: 'active' };
const supervisor: AuthenticatedUser = { ...admin, role: 'supervisor' };

// Mensaje SUN válido para la etiqueta de la fixture, con el contador indicado.
function sunMessage(counter: number) {
  const count = Buffer.alloc(3);
  count.writeUIntLE(counter, 0, 3);
  const content = Buffer.concat([
    Buffer.from([0xc7]),
    Buffer.from(uid, 'hex'),
    count,
    Buffer.alloc(5),
  ]);
  const metaKey = deriveTagKey(master, Buffer.from(uid, 'hex'), 2, 1);
  const fileKey = deriveTagKey(master, Buffer.from(uid, 'hex'), 1, 1);
  const encrypted = aesCbc(metaKey, Buffer.alloc(16), content);
  const sessionKey = aesCmac(
    fileKey,
    Buffer.concat([Buffer.from('3CC300010080', 'hex'), content.subarray(1, 11)]),
  );
  const mac = truncateMac(aesCmac(sessionKey, Buffer.alloc(0)));
  return `garita:nfc?e=${encrypted.toString('hex')}&c=${mac.toString('hex')}`;
}

function setup(
  values: Record<string, unknown> = {
    NFC_MASTER_KEY: master.toString('hex'),
    NFC_MASTER_KEY_VERSION: 1,
  },
) {
  const secureTag = {
    id: 'tag',
    uid,
    companyId: 'c',
    kind: 'secure',
    status: 'active',
    checkpointId: 'cp',
    lastCounter: 60,
    masterKeyVersion: 1,
  };
  const db = {
    checkpoint: { findFirst: jest.fn().mockResolvedValue({ id: 'cp', site: { name: 'Norte' } }) },
    nfcTag: {
      findFirst: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
      create: jest.fn().mockResolvedValue({
        id: 'new',
        status: 'active',
        associatedAt: new Date('2026-12-01T00:00:00Z'),
      }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  // Bases separadas, como en producción: la etiqueta de la empresa va por tenantPrisma y la búsqueda global por systemPrisma.
  const systemDb = { nfcTag: { findFirst: jest.fn().mockResolvedValue(null) } };
  const prisma = {
    tenantPrisma: { ...db, $transaction: (action: (tx: typeof db) => unknown) => action(db) },
    systemPrisma: systemDb,
  } as unknown as PrismaService;
  const resources = {
    findOwnedOrThrow: jest.fn().mockResolvedValue(undefined),
  } as unknown as TenantResourceService;
  const config = { get: (name: string) => values[name] } as unknown as ConfigService<Env, true>;
  return { db, systemDb, secureTag, service: new NfcTagsService(prisma, resources, config) };
}

describe('NfcTagsService verificación de lecturas', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('una etiqueta que no es segura no se verifica', async () => {
    const { service, db } = setup();
    db.nfcTag.findFirst.mockResolvedValueOnce({ id: 'tag', kind: 'basic' });
    await expect(service.verifyRead('tag', uid, sunMessage(61))).resolves.toBe('missing');
  });

  it('sin clave maestra la verificación no está disponible y avisa una sola vez', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { service, db, secureTag } = setup({});
    db.nfcTag.findFirst.mockResolvedValue(secureTag);

    await expect(service.verifyRead('tag', uid, sunMessage(61))).resolves.toBe('missing');
    await expect(service.verifyRead('tag', uid, sunMessage(61))).resolves.toBe('missing');

    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('una versión de clave guardada como texto se compara como número', async () => {
    const { service, db, secureTag } = setup({
      NFC_MASTER_KEY: master.toString('hex'),
      NFC_MASTER_KEY_VERSION: '1',
    });
    db.nfcTag.findFirst.mockResolvedValue(secureTag);

    await expect(service.verifyRead('tag', uid, sunMessage(61))).resolves.toBe('valid');
  });

  it('una lectura válida avanza el contador solo si el guardado es menor', async () => {
    const { service, db, secureTag } = setup();
    db.nfcTag.findFirst.mockResolvedValue(secureTag);

    await expect(service.verifyRead('tag', uid, sunMessage(61))).resolves.toBe('valid');
    expect(db.nfcTag.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'tag',
        OR: [{ lastCounter: null }, { lastCounter: { lt: 61 } }],
      },
      data: { lastCounter: 61 },
    });
  });

  it('una versión de clave que no es número ni texto no permite verificar', async () => {
    const { service, db, secureTag } = setup({
      NFC_MASTER_KEY: master.toString('hex'),
      NFC_MASTER_KEY_VERSION: true,
    });
    db.nfcTag.findFirst.mockResolvedValue(secureTag);

    await expect(service.verifyRead('tag', uid, sunMessage(61))).resolves.toBe('missing');
  });

  it('una etiqueta con otra versión de clave maestra no verifica', async () => {
    const { service, db, secureTag } = setup();
    db.nfcTag.findFirst.mockResolvedValue({ ...secureTag, masterKeyVersion: 2 });

    await expect(service.verifyRead('tag', uid, sunMessage(61))).resolves.toBe('missing');
  });

  it('una lectura sin mensaje, mal formada o con firma ajena se rechaza', async () => {
    const { service, db, secureTag } = setup();
    db.nfcTag.findFirst.mockResolvedValue(secureTag);

    await expect(service.verifyRead('tag', uid, null)).resolves.toBe('missing');
    await expect(service.verifyRead('tag', uid, 'garita:nfc?e=zz')).resolves.toBe(
      'invalid_signature',
    );
    // Cambia el primer carácter del MAC, siempre distinto del original.
    await expect(
      service.verifyRead(
        'tag',
        uid,
        sunMessage(61).replace(
          /c=(.)/,
          (_match, first: string) => `c=${first === '0' ? '1' : '0'}`,
        ),
      ),
    ).resolves.toBe('invalid_signature');
  });

  it('un contador ya usado se informa como repetido', async () => {
    const { service, db, secureTag } = setup();
    db.nfcTag.findFirst.mockResolvedValue(secureTag);

    await expect(service.verifyRead('tag', uid, sunMessage(60))).resolves.toBe('replayed');
    expect(db.nfcTag.updateMany).not.toHaveBeenCalled();
  });

  it('si otra lectura avanzó el contador en el medio, la lectura cuenta como repetida', async () => {
    const { service, db, secureTag } = setup();
    db.nfcTag.findFirst.mockResolvedValue(secureTag);
    db.nfcTag.updateMany.mockResolvedValueOnce({ count: 0 });

    await expect(service.verifyRead('tag', uid, sunMessage(61))).resolves.toBe('replayed');
  });

  it('un error de base al actualizar el contador se propaga y no marca la etiqueta como falsa', async () => {
    const { service, db, secureTag } = setup();
    db.nfcTag.findFirst.mockResolvedValue(secureTag);
    db.nfcTag.updateMany.mockRejectedValueOnce(new Error('base caída'));

    await expect(service.verifyRead('tag', uid, sunMessage(61))).rejects.toThrow('base caída');
  });
});

describe('NfcTagsService asociación y retiro', () => {
  it('asociar en un punto inexistente responde no encontrado', async () => {
    const { service, db } = setup();
    db.checkpoint.findFirst.mockResolvedValueOnce(null);

    await expect(service.associate('cp', { uid, confirmMove: false }, admin)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('un supervisor no ve una etiqueta de otro punto que no es visible para él', async () => {
    const { service, systemDb } = setup();
    const globalTag = {
      id: 'g',
      companyId: 'c',
      kind: 'basic',
      status: 'active',
      checkpointId: 'other',
      checkpoint: { name: 'Otro' },
    };
    systemDb.nfcTag.findFirst.mockResolvedValueOnce(globalTag);

    await expect(service.associate('cp', { uid, confirmMove: true }, supervisor)).rejects.toThrow(
      'Recurso no encontrado',
    );
  });

  it('dos asociaciones simultáneas responden conflicto de asociación', async () => {
    const { service, db } = setup();
    db.nfcTag.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('duplicado', {
        code: 'P2002',
        clientVersion: '7.0.0',
      }),
    );

    await expect(
      service.associate('cp', { uid, confirmMove: false }, admin),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('otro error al asociar se propaga sin disfrazarse', async () => {
    const { service, db } = setup();
    db.nfcTag.create.mockRejectedValueOnce(new Error('disco lleno'));

    await expect(service.associate('cp', { uid, confirmMove: false }, admin)).rejects.toThrow(
      'disco lleno',
    );
  });

  it('retirar en un punto sin etiqueta vigente responde no encontrado', async () => {
    const { service } = setup();

    await expect(service.remove('cp', admin)).rejects.toThrow(
      'El punto no tiene una etiqueta vigente',
    );
  });
});
