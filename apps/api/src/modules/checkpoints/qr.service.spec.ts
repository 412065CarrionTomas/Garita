import * as crypto from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../prisma/prisma.service';
import { QrService } from './qr.service';

describe('QrService', () => {
  const findFirst = jest.fn();
  const prisma = {
    tenantPrisma: { checkpoint: { findFirst } },
  } as unknown as PrismaService;
  const config = {
    get: () => 'fixed-test-qr-signing-secret-with-32-chars',
  } as unknown as ConfigService;
  const constantTimeCompare = jest.fn(crypto.timingSafeEqual);
  let service: QrService;

  beforeEach(() => {
    findFirst.mockReset();
    constantTimeCompare.mockClear();
    service = new QrService(
      config as unknown as ConfigService<never, true>,
      prisma,
      constantTimeCompare,
    );
  });

  it('verifies a signed active checkpoint', async () => {
    findFirst.mockResolvedValue({ id: 'point-1', siteId: 'site-1', qrVersion: 1 });
    const payload = service.createPayload('point-1', 1);
    await expect(service.verifyQrPayload(payload)).resolves.toEqual({
      valid: true,
      checkpoint: { id: 'point-1', siteId: 'site-1', qrVersion: 1 },
    });
  });

  it('rejects altered signatures and malformed QR contents', async () => {
    const payload = service.createPayload('point-1', 1);
    const signatureStart = payload.lastIndexOf('.') + 1;
    const firstSignatureCharacter = payload[signatureStart];
    const altered = `${payload.slice(0, signatureStart)}${
      firstSignatureCharacter === 'A' ? 'B' : 'A'
    }${payload.slice(signatureStart + 1)}`;
    await expect(service.verifyQrPayload(altered)).resolves.toEqual({
      valid: false,
      reason: 'signature',
    });
    await expect(service.verifyQrPayload('GQR1.point-1.nope.invalid')).resolves.toEqual({
      valid: false,
      reason: 'malformed',
    });
    expect(findFirst).not.toHaveBeenCalled();
  });

  it('uses the runtime constant-time comparator for equal length signatures', async () => {
    findFirst.mockResolvedValue(null);
    await service.verifyQrPayload(service.createPayload('point-1', 1));
    expect(constantTimeCompare).toHaveBeenCalledTimes(1);
  });

  it('rejects a signature from an outdated QR version', async () => {
    findFirst.mockResolvedValue({ id: 'point-1', siteId: 'site-1', qrVersion: 2 });
    await expect(service.verifyQrPayload(service.createPayload('point-1', 1))).resolves.toEqual({
      valid: false,
      reason: 'outdated',
    });
  });
});

describe('QrService ramas de firma y de configuración', () => {
  const findFirst = jest.fn();
  const prisma = { tenantPrisma: { checkpoint: { findFirst } } } as unknown as PrismaService;
  const compare = jest.fn(crypto.timingSafeEqual);

  it('no arranca sin secreto de firma', () => {
    expect(
      () =>
        new QrService(
          { get: () => undefined } as unknown as ConfigService<never, true>,
          prisma,
          compare,
        ),
    ).toThrow('QR_SIGNING_SECRET no está configurada');
  });

  const service = new QrService(
    { get: () => 'fixed-test-qr-signing-secret-with-32-chars' } as unknown as ConfigService<
      never,
      true
    >,
    prisma,
    compare,
  );
  const sign = (content: string) =>
    crypto
      .createHmac('sha256', 'fixed-test-qr-signing-secret-with-32-chars')
      .update(content)
      .digest('base64url');

  it.each([
    ['sin id de punto', 'GQR1..1.' + 'a'.repeat(43)],
    ['versión inválida', 'GQR1.point-1.0.' + 'a'.repeat(43)],
    ['firma de longitud incorrecta', 'GQR1.point-1.1.' + 'a'.repeat(40)],
    ['firma con caracteres inválidos', 'GQR1.point-1.1.' + '+'.repeat(43)],
    ['firma no canónica', 'GQR1.point-1.1.' + 'a'.repeat(42) + 'B'],
  ])('rechaza un QR con %s como malformado', async (_label, payload) => {
    await expect(service.verifyQrPayload(payload)).resolves.toEqual({
      valid: false,
      reason: 'malformed',
    });
  });

  it('rechaza un QR cuya firma de 43 caracteres no corresponde al contenido', async () => {
    // Firma real, pero del contenido de otro punto: el formato es correcto y la verificación falla.
    const bad = `GQR1.point-1.1.${sign('GQR1.point-2.1')}`;
    await expect(service.verifyQrPayload(bad)).resolves.toEqual({
      valid: false,
      reason: 'signature',
    });
  });

  it('un punto inexistente o inactivo es no encontrado', async () => {
    findFirst.mockResolvedValueOnce(null);
    const payload = service.createPayload('gone', 1);
    await expect(service.verifyQrPayload(payload)).resolves.toEqual({
      valid: false,
      reason: 'not_found',
    });
  });
});
