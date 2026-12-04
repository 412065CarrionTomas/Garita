import { aesBlock, aesCbc } from './crypto';
import {
  FACTORY_KEY,
  apdu,
  changeKey,
  authContinue,
  authFirst,
  checkFullResponse,
  finishAuth,
  fullCommand,
  ndefTemplate,
  sessionKeys,
} from './ev2';

describe('EV2 relay vectors', () => {
  // NXP AN12196 rev. 2.0, section 5.6, Table 14.
  const rndA = Buffer.from('13C5DB8A5930439FC3DEF9A4C675360F', 'hex');
  const first = Buffer.from('A04C124213C186F22399D33AC2A3021591AF', 'hex');
  const second = Buffer.from(
    '3FA64DB5446D1F34CD6EA311167F5E4985B89690C04A05F17FA7AB2F081206639100',
    'hex',
  );

  it('builds AuthenticateEV2First APDUs and session keys from AN12196 Table 14', () => {
    expect(authFirst()).toBe('9071000002000000');
    const continuation = authContinue(first, FACTORY_KEY, rndA);
    expect(continuation.command).toBe(
      '90AF00002035C3E05A752E0144BAC0DE51C1F22C56B34408A23D8AEA266CAB947EA8E0118D00',
    );
    const state = finishAuth(second, FACTORY_KEY, continuation.state);
    expect(state.ti?.toUpperCase()).toBe('9D00C4DF');
    const keys = sessionKeys(FACTORY_KEY, state);
    expect(keys.enc.toString('hex').toUpperCase()).toBe('1309C877509E5A215007FF0ED19CA564');
    expect(keys.mac.toString('hex').toUpperCase()).toBe('4C6626F5E72EA694202139295C7A7FC7');
  });

  it('builds and checks the ChangeFileSettings secure APDU from AN12196 Table 18', () => {
    const state = finishAuth(second, FACTORY_KEY, authContinue(first, FACTORY_KEY, rndA).state);
    const command = fullCommand(
      0x5f,
      Buffer.from([2]),
      Buffer.from('4000E0C1F121200000430000430000', 'hex'),
      1,
      state,
      FACTORY_KEY,
    );
    expect(command).toBe('905F0000190261B6D97903566E84C3AE5274467E89EAD799B7C1A0EF7A0400');
    expect(() => {
      checkFullResponse(Buffer.from('57BFF87B1241E93D9100', 'hex'), 1, state, FACTORY_KEY);
    }).not.toThrow();
    expect(() => {
      checkFullResponse(Buffer.from('57BFF87B1241E93C9100', 'hex'), 1, state, FACTORY_KEY);
    }).toThrow();
  });

  it('places encrypted PICCData and CMAC placeholders at non-overlapping NDEF offsets', () => {
    const template = ndefTemplate();
    expect(
      template.data.subarray(template.piccOffset, template.piccOffset + 32).toString('ascii'),
    ).toBe('0'.repeat(32));
    expect(
      template.data.subarray(template.macOffset, template.macOffset + 16).toString('ascii'),
    ).toBe('0'.repeat(16));
  });
});

// AN12196 ChangeKey Case 1: nonzero old key requires XOR; CRC is always over the new key.
it.each([Buffer.alloc(16), Buffer.from('F3847D627727ED3BC9C4CC050489B966', 'hex')])(
  'ChangeKey masks a non-authenticated slot with its actual old key %j',
  (oldKey) => {
    const state = {
      rndA: '13c5db8a5930439fc3def9a4c675360f',
      rndB: '00112233445566778899aabbccddeeff',
      ti: '11223344',
    };
    const newKey = Buffer.from('F3847D627727ED3BC9C4CC050489B966', 'hex');
    const command = Buffer.from(changeKey(2, newKey, 1, 0, state, FACTORY_KEY, oldKey), 'hex');
    const { enc } = sessionKeys(FACTORY_KEY, state);
    const iv = aesBlock(enc, Buffer.from('a55a1122334400000000000000000000', 'hex'));
    const plain = aesCbc(enc, iv, command.subarray(6, -9), true);
    expect(plain.subarray(0, 16)).toEqual(
      Buffer.from(newKey.map((byte, i) => byte ^ (oldKey[i] ?? 0))),
    );
    expect(plain.subarray(16, 21).toString('hex').toUpperCase()).toBe('01789DFADC');
  },
);

describe('EV2 ramas de validación y de sesión', () => {
  const state = { rndA: '00'.repeat(16), rndB: '11'.repeat(16), ti: '01020304' };

  it('rechaza datos de APDU que no caben en un solo comando', () => {
    expect(() => apdu(0xaf, Buffer.alloc(256))).toThrow('APDU demasiado largo');
  });

  it('rechaza una respuesta de primera autenticación con otra longitud o sin el estado 91AF', () => {
    expect(() => authContinue(Buffer.alloc(10), FACTORY_KEY)).toThrow(
      'Respuesta de autenticación inválida',
    );
    expect(() => authContinue(Buffer.alloc(18), FACTORY_KEY)).toThrow(
      'Respuesta de autenticación inválida',
    );
  });

  it('rechaza la respuesta final con otra longitud o sin el estado 9100', () => {
    expect(() => finishAuth(Buffer.alloc(10), FACTORY_KEY, state)).toThrow(
      'Respuesta final de autenticación inválida',
    );
    expect(() => finishAuth(Buffer.alloc(34), FACTORY_KEY, state)).toThrow(
      'Respuesta final de autenticación inválida',
    );
  });

  it('deriva claves de sesión de 16 bytes, distintas para cifrado y MAC', () => {
    const keys = sessionKeys(FACTORY_KEY, state);
    expect(keys.enc).toHaveLength(16);
    expect(keys.mac).toHaveLength(16);
    expect(keys.enc.equals(keys.mac)).toBe(false);
  });

  it('no envía un comando seguro sin sesión autenticada', () => {
    expect(() =>
      fullCommand(
        0x0f,
        Buffer.from([0]),
        Buffer.alloc(0),
        0,
        { rndA: state.rndA, rndB: state.rndB },
        FACTORY_KEY,
      ),
    ).toThrow('Sesión no autenticada');
  });

  it('rechaza una respuesta segura sin sesión, con otra longitud o con estado distinto de 9100', () => {
    // Largo 10 y terminada en 9100: lo único que la hace inválida es no tener sesión.
    const response = Buffer.concat([Buffer.alloc(8), Buffer.from('9100', 'hex')]);
    expect(() => {
      checkFullResponse(response, 0, { rndA: state.rndA, rndB: state.rndB }, FACTORY_KEY);
    }).toThrow('Respuesta segura inválida');
    expect(() => {
      checkFullResponse(Buffer.alloc(8), 0, state, FACTORY_KEY);
    }).toThrow('Respuesta segura inválida');
    expect(() => {
      checkFullResponse(Buffer.alloc(10), 0, state, FACTORY_KEY);
    }).toThrow('Respuesta segura inválida');
  });

  it('cambia la clave de aplicación sin enmascarar, con la versión al final del payload', () => {
    const newKey = Buffer.alloc(16, 1);
    // Clave anterior no nula: si la rama de la clave 0 enmascarara, el bloque cambiaría.
    const command = Buffer.from(
      changeKey(0, newKey, 1, 0, state, FACTORY_KEY, Buffer.alloc(16, 0xff)),
      'hex',
    );
    const { enc } = sessionKeys(FACTORY_KEY, state);
    // IV del comando seguro: 'A55A' + TI + contador (0) + 8 bytes en cero.
    const iv = aesBlock(
      enc,
      Buffer.concat([Buffer.from('A55A', 'hex'), Buffer.from(state.ti, 'hex'), Buffer.alloc(10)]),
    );
    // Sin cabecera de 6 bytes (CLA..Lc y número de clave) ni firma de 8 bytes más Le.
    const plain = aesCbc(enc, iv, command.subarray(6, -9), true);
    // Bloque completo de 32 bytes: clave, versión, padding ISO (0x80 y ceros); sin CRC32.
    expect(plain).toEqual(Buffer.concat([newKey, Buffer.from([1, 0x80]), Buffer.alloc(14)]));
  });
});
