import { searchTerms } from './pagination';
import {
  clientUserSchema,
  clientUsersSchema,
  createClientUserRequestSchema,
  createUserRequestSchema,
  emptyRequestSchema,
  emptyResponseSchema,
  invitationRedeemRequestSchema,
  invitationRedeemResponseSchema,
  listUsersQuerySchema,
  personnelRoleSchema,
  personnelStatusSchema,
  personnelUserSchema,
  updateUserRequestSchema,
  usersPageSchema,
} from './users';
import { LEGAL_VERSION } from './legal';

describe('listUsersQuerySchema', () => {
  it('acepta solo los tamaños de página ofrecidos y usa 10 por defecto', () => {
    expect(listUsersQuerySchema.parse({}).porPagina).toBe(10);
    expect(listUsersQuerySchema.parse({ porPagina: '20' }).porPagina).toBe(20);
    expect(listUsersQuerySchema.safeParse({ porPagina: '3' }).success).toBe(false);
    expect(listUsersQuerySchema.safeParse({ porPagina: '5' }).success).toBe(false);
    expect(listUsersQuerySchema.safeParse({ porPagina: '7' }).success).toBe(false);
    expect(listUsersQuerySchema.safeParse({ porPagina: '1000' }).success).toBe(false);
  });

  it('rechaza páginas que desbordarían el desplazamiento', () => {
    expect(listUsersQuerySchema.safeParse({ pagina: '1000000000' }).success).toBe(false);
  });
});

describe('searchTerms', () => {
  it('separa por espacios y se queda con 8 palabras como máximo', () => {
    expect(searchTerms('  bruno   paz ')).toEqual(['bruno', 'paz']);
    expect(searchTerms(undefined)).toEqual([]);
    expect(searchTerms('a b c d e f g h i j')).toHaveLength(8);
  });
});

const person = {
  firstName: 'Ana',
  lastName: 'Paz',
  email: 'Ana.Paz@Ejemplo.com',
  phone: '+54 9 351 1234567',
  role: 'guard',
};

describe('alta de personal', () => {
  it('normaliza el correo y acepta un teléfono internacional con espacios', () => {
    const parsed = createUserRequestSchema.parse(person);
    expect(parsed.email).toBe('ana.paz@ejemplo.com');
    expect(parsed.phone).toBe('+54 9 351 1234567');
  });

  it('rechaza un teléfono sin código de país o demasiado largo', () => {
    const phoneIssue = createUserRequestSchema.safeParse({ ...person, phone: '3511234567' });
    expect(phoneIssue.success).toBe(false);
    expect(phoneIssue.error?.issues[0]?.message).toBe('Ingresá un teléfono celular internacional');
    expect(
      createUserRequestSchema.safeParse({ ...person, phone: '+1 2345 6789 0123 4567' }).success,
    ).toBe(false);
    // Los dos pasan la regex: 16 caracteres sin espacios se acepta y 17 los rechaza el tope.
    expect(
      createUserRequestSchema.safeParse({ ...person, phone: '+123456789012345' }).success,
    ).toBe(true);
    expect(
      createUserRequestSchema.safeParse({ ...person, phone: '+1234567890123456' }).success,
    ).toBe(false);
  });

  it('exige nombre y apellido de entre 2 y 60 caracteres y un rol de personal', () => {
    expect(createUserRequestSchema.safeParse({ ...person, firstName: 'A' }).success).toBe(false);
    expect(createUserRequestSchema.safeParse({ ...person, lastName: 'x'.repeat(61) }).success).toBe(
      false,
    );
    expect(createUserRequestSchema.safeParse({ ...person, role: 'client' }).success).toBe(false);
    expect(personnelRoleSchema.options).toEqual(['supervisor', 'guard']);
    expect(personnelStatusSchema.options).toEqual(['invitation_pending', 'active', 'deactivated']);
  });
});

describe('edición de personal', () => {
  it('permite cambiar solo algunos campos, pero no una edición vacía', () => {
    expect(updateUserRequestSchema.parse({ phone: '+54 351 123 4567' })).toEqual({
      phone: '+54 351 123 4567',
    });
    expect(updateUserRequestSchema.safeParse({}).success).toBe(false);
  });
});

describe('invitación y respuestas de personal', () => {
  it('canjea la invitación solo con la versión legal vigente', () => {
    expect(
      invitationRedeemRequestSchema.safeParse({ token: 'tok', acceptedLegalVersion: LEGAL_VERSION })
        .success,
    ).toBe(true);
    expect(
      invitationRedeemRequestSchema.safeParse({ token: 'tok', acceptedLegalVersion: '2025-01-01' })
        .success,
    ).toBe(false);
    expect(
      invitationRedeemResponseSchema.safeParse({
        passwordSetupUrl: 'https://garita.app/clave',
        role: 'client',
      }).success,
    ).toBe(true);
    // Cada campo inválido por separado: si uno dejara de validarse, el otro lo seguiría marcando.
    expect(
      invitationRedeemResponseSchema.safeParse({ passwordSetupUrl: 'no', role: 'client' }).success,
    ).toBe(false);
    expect(
      invitationRedeemResponseSchema.safeParse({
        passwordSetupUrl: 'https://garita.app/clave',
        role: 'admin',
      }).success,
    ).toBe(false);
  });

  it('confirma con ok true y no acepta cuerpo en los pedidos vacíos', () => {
    expect(emptyResponseSchema.safeParse({ ok: true }).success).toBe(true);
    expect(emptyResponseSchema.safeParse({ ok: false }).success).toBe(false);
    expect(emptyRequestSchema.safeParse({}).success).toBe(true);
    expect(emptyRequestSchema.safeParse({ extra: 1 }).success).toBe(false);
  });

  const personnel = {
    id: 'u1',
    firstName: 'Ana',
    lastName: 'Paz',
    email: 'ana@ejemplo.com',
    phone: null,
    employeeNumber: '42',
    role: 'supervisor',
    status: 'active',
    invitationStatus: null,
  };

  it('lista al personal con su estado de invitación y el resumen de la página', () => {
    expect(
      personnelUserSchema.safeParse({ ...personnel, invitationStatus: 'failed' }).success,
    ).toBe(true);
    expect(personnelUserSchema.safeParse({ ...personnel, role: 'client' }).success).toBe(false);
    expect(
      usersPageSchema.safeParse({
        items: [personnel],
        pagina: 1,
        total: 1,
        paginas: 1,
        resumen: { active: 1, invitation_pending: 0, invitation_failed: 0, deactivated: 0 },
      }).success,
    ).toBe(true);
    expect(
      usersPageSchema.safeParse({
        items: [],
        pagina: 1,
        total: 0,
        paginas: 0,
        resumen: { active: 0 },
      }).success,
    ).toBe(false);
  });

  it('describe a los usuarios cliente con su cliente y último ingreso', () => {
    const client = {
      ...personnel,
      role: 'client',
      clientId: 'c1',
      position: 'Gerente',
      lastLoginAt: null,
    };
    expect(clientUserSchema.safeParse(client).success).toBe(true);
    expect(clientUsersSchema.safeParse([client]).success).toBe(true);
    expect(clientUsersSchema.safeParse([{ ...client, role: 'guard' }]).success).toBe(false);
    expect(
      createClientUserRequestSchema.safeParse({
        firstName: 'Ana',
        lastName: 'Paz',
        email: 'a@b.com',
      }).success,
    ).toBe(true);
    expect(
      createClientUserRequestSchema.safeParse({
        firstName: 'Ana',
        lastName: 'Paz',
        email: 'a@b.com',
        role: 'client',
      }).success,
    ).toBe(false);
  });
});
