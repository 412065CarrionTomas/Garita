import {
  formatLegalDate,
  LEGAL_OWNER,
  LEGAL_VERSION,
  legalAcceptanceRequestSchema,
  privacyPolicy,
  termsOfService,
} from './legal';

describe('fecha legal', () => {
  it('muestra la fecha ISO en formato argentino', () => {
    expect(formatLegalDate('2026-11-22')).toBe('22/11/2026');
  });

  it('no se rompe con una fecha incompleta', () => {
    expect(formatLegalDate('2026-11')).toBe('/11/2026');
    expect(formatLegalDate('2026')).toBe('//2026');
  });
});

describe('documentos legales', () => {
  it('publica los documentos con la versión vigente y el titular', () => {
    expect(LEGAL_VERSION).toBe('2026-12-01');
    expect(LEGAL_OWNER.email).toBe('soporte.app.garita@gmail.com');
    for (const doc of [termsOfService, privacyPolicy]) {
      expect(doc.updatedAt).toBe(LEGAL_VERSION);
      expect(doc.intro).toContain(LEGAL_OWNER.name);
      expect(doc.sections.length).toBeGreaterThan(0);
      for (const section of doc.sections) {
        expect(section.heading).not.toBe('');
        expect(section.paragraphs.length).toBeGreaterThan(0);
      }
    }
    expect(termsOfService.title).toBe('Términos y Condiciones de uso');
    expect(privacyPolicy.title).toBe('Política de Privacidad');
  });

  it('acepta solo la versión vigente al aceptar los documentos', () => {
    expect(legalAcceptanceRequestSchema.safeParse({ version: LEGAL_VERSION }).success).toBe(true);
    expect(legalAcceptanceRequestSchema.safeParse({ version: '2025-01-01' }).success).toBe(false);
    expect(legalAcceptanceRequestSchema.safeParse({}).success).toBe(false);
  });
});
