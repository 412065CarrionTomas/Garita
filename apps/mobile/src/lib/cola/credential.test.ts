import {
  deleteShiftCredential,
  getShiftCredential,
  getShiftCredentialToken,
  readShiftCredentialToken,
  resetCredentialStoreForTesting,
  saveShiftCredential,
  setCredentialStoreForTesting,
} from './credential';

describe('shift credential storage', () => {
  const store = new Map<string, string>();

  beforeEach(() => {
    store.clear();
    setCredentialStoreForTesting({
      setItem: async (k, v) => {
        store.set(k, v);
      },
      getItem: async (k) => store.get(k) ?? null,
      deleteItem: async (k) => {
        store.delete(k);
      },
    });
  });

  afterEach(() => {
    resetCredentialStoreForTesting();
  });

  describe('readShiftCredentialToken', () => {
    it('devuelve el token guardado', async () => {
      await saveShiftCredential({ token: 'tok', expiresAt: '2026-10-21T18:00:00.000Z' });
      expect(await readShiftCredentialToken()).toBe('tok');
    });

    it('propaga el error del almacenamiento: no es lo mismo que no tener credencial', async () => {
      setCredentialStoreForTesting({
        setItem: async () => undefined,
        getItem: async () => {
          throw new Error('Keystore bloqueado');
        },
        deleteItem: async () => undefined,
      });
      await expect(readShiftCredentialToken()).rejects.toThrow('Keystore bloqueado');
    });

    it.each([
      ['ausente', null],
      ['JSON corrupto', '{no es json'],
      ['esquema inválido', JSON.stringify({ token: 1 })],
    ])('devuelve null si está %s', async (_label, raw) => {
      setCredentialStoreForTesting({
        setItem: async () => undefined,
        getItem: async () => raw,
        deleteItem: async () => undefined,
      });
      expect(await readShiftCredentialToken()).toBeNull();
    });
  });

  it('saves and retrieves valid shift credential', async () => {
    const cred = {
      token: 'jwt-shift-token-12345',
      expiresAt: '2026-10-21T18:00:00.000Z',
    };

    await saveShiftCredential(cred);
    const retrieved = await getShiftCredential();
    expect(retrieved).toEqual(cred);
    expect(await getShiftCredentialToken()).toBe('jwt-shift-token-12345');
  });

  it('uses a key that SecureStore accepts', async () => {
    await saveShiftCredential({ token: 't', expiresAt: '2026-10-21T18:00:00.000Z' });
    expect([...store.keys()]).toEqual([expect.stringMatching(/^[\w.-]+$/)]);
  });

  it('returns null if no credential is saved', async () => {
    expect(await getShiftCredential()).toBeNull();
    expect(await getShiftCredentialToken()).toBeNull();
  });

  it('deletes stored shift credential', async () => {
    const cred = {
      token: 'jwt-shift-token-12345',
      expiresAt: '2026-10-21T18:00:00.000Z',
    };
    await saveShiftCredential(cred);
    expect(await getShiftCredentialToken()).toBe('jwt-shift-token-12345');

    await deleteShiftCredential();
    expect(await getShiftCredential()).toBeNull();
    expect(await getShiftCredentialToken()).toBeNull();
  });

  it('rejects invalid credential schema', async () => {
    await expect(
      saveShiftCredential({
        token: '',
        expiresAt: 'invalid-date',
      } as never),
    ).rejects.toThrow();
  });
});

describe('shift credential storage con SecureStore por defecto', () => {
  afterEach(() => {
    resetCredentialStoreForTesting();
  });

  it('guarda, lee y borra la credencial en SecureStore cuando no hay almacenamiento de prueba', async () => {
    resetCredentialStoreForTesting();
    const credential = { token: 'defecto', expiresAt: '2026-10-21T18:00:00.000Z' };

    await saveShiftCredential(credential);
    await expect(getShiftCredential()).resolves.toEqual(credential);
    await expect(readShiftCredentialToken()).resolves.toBe('defecto');

    await deleteShiftCredential();
    await expect(getShiftCredential()).resolves.toBeNull();
  });
});
