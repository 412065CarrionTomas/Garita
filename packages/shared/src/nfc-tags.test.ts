import {
  associateNfcTagSchema,
  identifiedNfcTagSchema,
  identifyNfcTagSchema,
  includeNfcTagQuerySchema,
  nfcConfigurationSitesSchema,
  nfcTagStatusSchema,
  nfcTagSummarySchema,
  normalizeNfcUid,
  nfcTagUidSchema,
} from './nfc-tags';

describe('UID NFC', () => {
  it('normaliza minúsculas y separadores', () => {
    expect(normalizeNfcUid('04:a1-02 0b')).toBe('04A1020B');
    expect(associateNfcTagSchema.parse({ uid: '04:a1-02 0b' }).uid).toBe('04A1020B');
  });

  it('acepta UID de 8 bytes ISO 15693', () => {
    expect(normalizeNfcUid('E004015012345678')).toBe('E004015012345678');
  });

  it.each(['g4a1020b', '04A102', '04A1020B0C0D0E0F123456', '04A1020'])(
    'rechaza UID inválido %s',
    (uid) => {
      expect(() => normalizeNfcUid(uid)).toThrow('El identificador NFC no es válido');
      expect(nfcTagUidSchema.safeParse(uid).success).toBe(false);
    },
  );
});

describe('etiquetas NFC en la API', () => {
  it('no mueve la etiqueta de otro punto sin confirmarlo', () => {
    expect(associateNfcTagSchema.parse({ uid: '04A1020B' }).confirmMove).toBe(false);
    expect(associateNfcTagSchema.parse({ uid: '04A1020B', confirmMove: true }).confirmMove).toBe(
      true,
    );
  });

  it('acepta el filtro de etiqueta solo como true o false', () => {
    expect(includeNfcTagQuerySchema.safeParse({}).success).toBe(true);
    expect(includeNfcTagQuerySchema.safeParse({ incluirEtiqueta: 'true' }).success).toBe(true);
    expect(includeNfcTagQuerySchema.safeParse({ incluirEtiqueta: 'si' }).success).toBe(false);
  });

  it('describe el estado de la etiqueta y su resumen con fecha ISO o Date', () => {
    expect(nfcTagStatusSchema.safeParse('replaced').success).toBe(true);
    expect(nfcTagStatusSchema.safeParse('lost').success).toBe(false);
    expect(
      nfcTagSummarySchema.safeParse({ status: 'active', associatedAt: '2026-11-01T10:00:00.000Z' })
        .success,
    ).toBe(true);
    expect(
      nfcTagSummarySchema.safeParse({
        status: 'removed',
        associatedAt: new Date(),
        uid: '04A1020B',
      }).success,
    ).toBe(true);
    expect(nfcTagSummarySchema.safeParse({ status: 'active', associatedAt: 'ayer' }).success).toBe(
      false,
    );
  });

  it('cuenta las etiquetas vigentes de cada predio NFC, sin valores negativos', () => {
    const sites = [{ id: 's1', name: 'Norte', total: 10, tagged: 7 }];
    expect(nfcConfigurationSitesSchema.parse(sites)).toEqual(sites);
    expect(
      nfcConfigurationSitesSchema.safeParse([{ id: 's1', name: 'Norte', total: 10, tagged: -1 }])
        .success,
    ).toBe(false);
  });

  it('identifica la etiqueta leída con su punto, predio y última lectura', () => {
    expect(identifyNfcTagSchema.parse({ uid: '04:a1:02:0b' })).toEqual({ uid: '04A1020B' });
    const identified = {
      status: 'active',
      kind: 'secure',
      associatedAt: '2026-11-01T10:00:00.000Z',
      endedAt: null,
      checkpoint: { id: 'p1', name: 'Portón', position: 1 },
      site: { id: 's1', name: 'Norte' },
      lastReadAt: '2026-11-02T10:00:00.000Z',
    };
    expect(identifiedNfcTagSchema.safeParse(identified).success).toBe(true);
    expect(
      identifiedNfcTagSchema.safeParse({ ...identified, kind: 'basic', endedAt: null }).success,
    ).toBe(true);
    expect(identifiedNfcTagSchema.safeParse({ ...identified, kind: 'qr' }).success).toBe(false);
    expect(
      identifiedNfcTagSchema.safeParse({
        ...identified,
        checkpoint: { id: 'p1', name: 'Portón', position: 1.5 },
      }).success,
    ).toBe(false);
  });
});
