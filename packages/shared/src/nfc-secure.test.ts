import {
  secureTagCommandSchema,
  secureTagConfirmSchema,
  secureTagStartSchema,
  secureTagStepResponseSchema,
} from './nfc-secure';

const version = 'a'.repeat(56);

describe('inicio del enlace seguro de la etiqueta NFC', () => {
  it('normaliza el identificador de la etiqueta y exige una versión de 56 hexadecimales', () => {
    const parsed = secureTagStartSchema.parse({ uid: '04:a1:b2:c3', version });
    expect(parsed.uid).toBe('04A1B2C3');
    expect(
      secureTagStartSchema.safeParse({ uid: '04A1B2C3', version: 'a'.repeat(55) }).success,
    ).toBe(false);
    expect(
      secureTagStartSchema.safeParse({ uid: '04A1B2C3', version: 'g'.repeat(56) }).success,
    ).toBe(false);
  });

  it('rechaza un identificador que no es hexadecimal o tiene longitud impar', () => {
    // Longitud válida (8 y 9 caracteres) para que llegue a la regla de hexadecimal y de paridad.
    expect(secureTagStartSchema.safeParse({ uid: 'G4A1B2C3', version }).success).toBe(false);
    expect(secureTagStartSchema.safeParse({ uid: '04A1B2C3D', version }).success).toBe(false);
  });
});

describe('respuesta y confirmación del enlace seguro', () => {
  it('acepta una respuesta de la etiqueta en bytes hexadecimales completos', () => {
    expect(secureTagCommandSchema.safeParse({ response: '0A0B' }).success).toBe(true);
    expect(secureTagCommandSchema.safeParse({ response: '0A0' }).success).toBe(false);
    expect(secureTagCommandSchema.safeParse({ response: '0A' }).success).toBe(false);
    expect(secureTagCommandSchema.safeParse({ response: 'ZZ00' }).success).toBe(false);
  });

  it('confirma con el mensaje SDM entre 1 y 512 caracteres', () => {
    expect(secureTagConfirmSchema.safeParse({ sdmMessage: 'x' }).success).toBe(true);
    expect(secureTagConfirmSchema.safeParse({ sdmMessage: '' }).success).toBe(false);
    expect(secureTagConfirmSchema.safeParse({ sdmMessage: 'x'.repeat(513) }).success).toBe(false);
  });

  it('devuelve el próximo comando en hexadecimal mayúsculo, o null al terminar', () => {
    expect(
      secureTagStepResponseSchema.safeParse({ sessionId: 's1', apdu: '90AF', complete: false })
        .success,
    ).toBe(true);
    expect(
      secureTagStepResponseSchema.safeParse({ sessionId: 's1', apdu: null, complete: true })
        .success,
    ).toBe(true);
    expect(
      secureTagStepResponseSchema.safeParse({ sessionId: 's1', apdu: '90A', complete: false })
        .success,
    ).toBe(false);
    expect(
      secureTagStepResponseSchema.safeParse({ sessionId: 's1', apdu: '90af', complete: false })
        .success,
    ).toBe(false);
  });
});
