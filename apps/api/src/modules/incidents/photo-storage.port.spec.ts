import { createHash } from 'node:crypto';
import { ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { ZodError } from 'zod';
import type { Env } from '../../config/env';
import { CloudinaryPhotoStorage, INCIDENT_PHOTO_MAX_BYTES } from './photo-storage.port';

describe('CloudinaryPhotoStorage', () => {
  const createConfig = (vars: Partial<Env> = {}) =>
    ({
      get: jest.fn((key: string) => {
        const envs: Record<string, unknown> = {
          CLOUDINARY_CLOUD_NAME: 'test-cloud',
          CLOUDINARY_API_KEY: 'test-api-key',
          CLOUDINARY_API_SECRET: 'test-api-secret',
          ...vars,
        };
        return envs[key];
      }),
    }) as unknown as ConfigService<Env, true>;

  it('genera una URL firmada de descarga para miniatura con transformaciones', () => {
    const storage = new CloudinaryPhotoStorage(createConfig());
    const urlString = storage.signedUrl('incident-photo-123', 'thumbnail');
    const url = new URL(urlString);

    expect(url.protocol).toBe('https:');
    expect(url.hostname).toBe('api.cloudinary.com');
    expect(url.pathname).toBe('/v1_1/test-cloud/image/download');
    expect(url.searchParams.get('public_id')).toBe('incident-photo-123');
    expect(url.searchParams.get('transformation')).toBe('c_limit,h_320,w_320');
    expect(url.searchParams.get('api_key')).toBe('test-api-key');
    expect(url.searchParams.get('type')).toBe('authenticated');
    expect(url.searchParams.get('format')).toBe('jpg');
    expect(url.searchParams.has('signature')).toBe(true);
    expect(url.searchParams.has('expires_at')).toBe(true);
  });

  it('genera una URL firmada de descarga para tamaño completo sin transformaciones', () => {
    const storage = new CloudinaryPhotoStorage(createConfig());
    const urlString = storage.signedUrl('incident-photo-123', 'full');
    const url = new URL(urlString);

    expect(url.searchParams.get('public_id')).toBe('incident-photo-123');
    expect(url.searchParams.has('transformation')).toBe(false);
    expect(url.searchParams.has('signature')).toBe(true);
  });

  it('lanza ServiceUnavailableException si faltan credenciales de Cloudinary', () => {
    const storage = new CloudinaryPhotoStorage(createConfig({ CLOUDINARY_CLOUD_NAME: undefined }));
    expect(() => storage.signedUrl('incident-photo-123', 'full')).toThrow(
      ServiceUnavailableException,
    );
  });

  it.each(['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET'] as const)(
    'no firma ni consulta fotos si falta %s',
    async (missing) => {
      const storage = new CloudinaryPhotoStorage(createConfig({ [missing]: '' }));
      expect(() => storage.signedUrl('incident-photo-123', 'full')).toThrow(
        ServiceUnavailableException,
      );
      // Sin importar si el error sale síncrono o como rechazo de la promesa, el llamador lo recibe igual.
      await expect(
        Promise.resolve().then(() => storage.authorizeUpload('company-1', 'incident-1')),
      ).rejects.toThrow(ServiceUnavailableException);
      await expect(storage.inspectUpload('incident-photo-123')).rejects.toThrow(
        ServiceUnavailableException,
      );
    },
  );

  it('firma la subida autenticada dentro de la carpeta de la empresa', async () => {
    const storage = new CloudinaryPhotoStorage(createConfig());
    const upload = await storage.authorizeUpload('company-1', 'incident-9');

    expect(upload.publicId).toMatch(/^incidentes\/company-1\/incident-9\/[0-9a-f-]{36}$/);
    expect(upload.cloudName).toBe('test-cloud');
    expect(upload.apiKey).toBe('test-api-key');
    expect(upload.type).toBe('authenticated');
    expect(upload.uploadUrl).toBe('https://api.cloudinary.com/v1_1/test-cloud/image/upload');
    const expectedSignature = createHash('sha1')
      .update(
        `folder=incidentes/company-1&overwrite=false&public_id=${upload.publicId}&timestamp=${upload.timestamp}&type=authenticatedtest-api-secret`,
      )
      .digest('hex');
    expect(upload.signature).toBe(expectedSignature);
  });

  describe('inspectUpload', () => {
    const publicId = 'incidentes/company-1/incident-1/photo';
    const inspectUrl =
      'https://api.cloudinary.com/v1_1/test-cloud/resources/image/authenticated/incidentes/company-1/incident-1/photo';
    const basicAuth = `Basic ${Buffer.from('test-api-key:test-api-secret').toString('base64')}`;
    const validAsset = {
      public_id: publicId,
      type: 'authenticated',
      width: 800,
      height: 600,
      bytes: 1024,
    };

    afterEach(() => {
      jest.restoreAllMocks();
    });

    const respondWith = (body: unknown, status = 200) =>
      jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(new Response(JSON.stringify(body), { status }));

    it('consulta el recurso autenticado con las credenciales de la cuenta', async () => {
      const fetchSpy = respondWith(validAsset);
      await new CloudinaryPhotoStorage(createConfig()).inspectUpload(publicId);

      const [requested, init] = fetchSpy.mock.calls[0] ?? [];
      expect((requested as URL).href).toBe(inspectUrl);
      expect(init).toEqual({ headers: { Authorization: basicAuth } });
    });

    it('devuelve las dimensiones y el peso de una foto válida', async () => {
      respondWith(validAsset);
      await expect(
        new CloudinaryPhotoStorage(createConfig()).inspectUpload(publicId),
      ).resolves.toEqual({ width: 800, height: 600, bytes: 1024 });
    });

    it('acepta una foto de exactamente el tamaño máximo', async () => {
      respondWith({ ...validAsset, bytes: INCIDENT_PHOTO_MAX_BYTES });
      await expect(
        new CloudinaryPhotoStorage(createConfig()).inspectUpload(publicId),
      ).resolves.toEqual({ width: 800, height: 600, bytes: INCIDENT_PHOTO_MAX_BYTES });
    });

    it('devuelve null si Cloudinary no tiene la foto', async () => {
      respondWith({ error: { message: 'Resource not found' } }, 404);
      await expect(
        new CloudinaryPhotoStorage(createConfig()).inspectUpload(publicId),
      ).resolves.toBeNull();
    });

    it('falla si Cloudinary responde con un error distinto de 404', async () => {
      respondWith({ error: { message: 'boom' } }, 500);
      await expect(
        new CloudinaryPhotoStorage(createConfig()).inspectUpload(publicId),
      ).rejects.toThrow('Cloudinary no pudo verificar la foto');
    });

    it('rechaza una respuesta que no tiene la forma esperada', async () => {
      const { width: _width, ...withoutWidth } = validAsset;
      respondWith(withoutWidth);
      await expect(
        new CloudinaryPhotoStorage(createConfig()).inspectUpload(publicId),
      ).rejects.toThrow(ZodError);
    });

    it('devuelve los bytes de una foto que supera el máximo para que el servicio la rechace con 409', async () => {
      respondWith({ ...validAsset, bytes: INCIDENT_PHOTO_MAX_BYTES + 1 });
      await expect(
        new CloudinaryPhotoStorage(createConfig()).inspectUpload(publicId),
      ).resolves.toEqual({ width: 800, height: 600, bytes: INCIDENT_PHOTO_MAX_BYTES + 1 });
    });

    it.each([
      ['otro identificador', { public_id: 'incidentes/otra/foto' }],
      ['un tipo que no es autenticado', { type: 'upload' }],
    ])('rechaza una foto con %s', async (_label, override) => {
      respondWith({ ...validAsset, ...override });
      await expect(
        new CloudinaryPhotoStorage(createConfig()).inspectUpload(publicId),
      ).rejects.toThrow('La foto no cumple las condiciones de seguridad');
    });
  });
});
