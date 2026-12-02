import {
  clientAccessSchema,
  clientInputSchema,
  clientListItemSchema,
  clientListQuerySchema,
  clientResponseSchema,
  clientsPageSchema,
  formatCuit,
  isValidCuit,
  siteInputSchema,
  siteListQuerySchema,
  siteResponseSchema,
  sitesResponseSchema,
  supervisorAssignmentSchema,
} from './sites';

it('exige ubicar el predio y permite ubicaciones sobre un solo eje cero', () => {
  const site = { clientId: 'c1', name: 'Predio', address: 'Calle', latitude: 0, longitude: 0 };
  expect(siteInputSchema.safeParse(site).success).toBe(false);
  expect(siteInputSchema.safeParse({ ...site, longitude: -58 }).success).toBe(true);
  expect(siteInputSchema.safeParse({ ...site, latitude: -34 }).success).toBe(true);
});

it('normaliza el CUIT, valida su dígito verificador y admite que falte', () => {
  const client = {
    name: 'Cliente',
    firstName: 'Ana',
    lastName: 'Paz',
    phone: '+541112345678',
    email: 'ana@example.invalid',
  };
  const parse = (taxId?: string) => clientInputSchema.safeParse({ ...client, taxId });
  expect(parse('30-71428910-8').data?.taxId).toBe('30714289108');
  expect(parse('20.47001608 7').data?.taxId).toBe('20470016087');
  // Con resto 0 el dígito verificador es 0.
  expect(parse('20000000060').success).toBe(true);
  expect(parse('30-71428910-4').success).toBe(false);
  expect(parse('3071428910').success).toBe(false);
  expect(parse('').data?.taxId).toBe('');
  expect(parse().success).toBe(true);
  expect(formatCuit('30714289108')).toBe('30-71428910-8');
});

it('valida un CUIT de 11 dígitos con verificador correcto', () => {
  expect(isValidCuit('20000000060')).toBe(true);
  expect(isValidCuit('30714289104')).toBe(false);
  expect(isValidCuit('2000000006')).toBe(false);
  expect(isValidCuit('2000000006A')).toBe(false);
});

it('describe el acceso del cliente al portal', () => {
  expect(clientAccessSchema.options).toEqual(['restored', 'invited', 'failed', 'none']);
  expect(clientAccessSchema.safeParse('pending').success).toBe(false);
});

it('trata el filtro vacío como sin filtro y ordena clientes por nombre por defecto', () => {
  expect(clientListQuerySchema.parse({ estado: '' })).toMatchObject({
    orden: 'nombre',
    sentido: 'asc',
    pagina: 1,
    porPagina: 10,
  });
  expect(clientListQuerySchema.parse({ estado: '' }).estado).toBeUndefined();
  expect(clientListQuerySchema.parse({ estado: 'inactive' }).estado).toBe('inactive');
  expect(clientListQuerySchema.safeParse({ estado: 'borrado' }).success).toBe(false);
  expect(clientListQuerySchema.safeParse({ orden: 'dni' }).success).toBe(false);
});

it('filtra predios por cliente y estado, con vacío como sin filtro', () => {
  expect(siteListQuerySchema.parse({ cliente: '', estado: '' })).toEqual({
    cliente: undefined,
    estado: undefined,
  });
  expect(siteListQuerySchema.parse({ cliente: 'c1', estado: 'active' })).toEqual({
    cliente: 'c1',
    estado: 'active',
  });
});

it('asigna supervisores sin repetir y con id no vacío', () => {
  expect(supervisorAssignmentSchema.safeParse({ supervisorIds: ['s1', 's2'] }).success).toBe(true);
  const duplicated = supervisorAssignmentSchema.safeParse({ supervisorIds: ['s1', 's1'] });
  expect(duplicated.success).toBe(false);
  expect(duplicated.error?.issues[0]?.message).toBe('No se permiten supervisores duplicados');
  expect(supervisorAssignmentSchema.safeParse({ supervisorIds: [''] }).success).toBe(false);
});

const clientRow = {
  id: 'c1',
  name: 'Transportes del Sur',
  firstName: 'Ana',
  lastName: 'Paz',
  position: null,
  phone: '+541112345678',
  email: 'ana@ejemplo.com',
  taxId: '20000000060',
  status: 'active',
  _count: { sites: 2 },
};

it('lista clientes con sus predios y la página con el resumen por estado', () => {
  expect(clientListItemSchema.safeParse(clientRow).success).toBe(true);
  expect(clientListItemSchema.safeParse({ ...clientRow, status: 'borrado' }).success).toBe(false);
  expect(clientListItemSchema.safeParse({ ...clientRow, _count: {} }).success).toBe(false);
  expect(
    clientsPageSchema.safeParse({
      items: [clientRow],
      pagina: 1,
      total: 1,
      paginas: 1,
      resumen: { active: 1, inactive: 0 },
    }).success,
  ).toBe(true);
  expect(
    clientsPageSchema.safeParse({
      items: [],
      pagina: 1,
      total: 0,
      paginas: 0,
      resumen: { active: 0 },
    }).success,
  ).toBe(false);
});

it('acepta el cliente con coordenadas como número o texto y rechaza un predio sin dirección', () => {
  const site = {
    id: 'p1',
    clientId: 'c1',
    name: 'Depósito',
    address: 'Ruta 9 km 12',
    latitude: '-31.42',
    longitude: -64.18,
    status: 'active',
    maxSpeedProfile: 'vehicle',
    maxSpeedKmh: 60,
    supervisors: [{ user: { id: 'u1' } }],
    hasActiveSupervisor: true,
  };
  expect(siteResponseSchema.safeParse(site).success).toBe(true);
  expect(sitesResponseSchema.safeParse([site]).success).toBe(true);
  expect(sitesResponseSchema.safeParse([{ ...site, address: undefined }]).success).toBe(false);
  expect(siteResponseSchema.safeParse({ ...site, maxSpeedProfile: 'moto' }).success).toBe(false);
  expect(siteResponseSchema.safeParse({ ...site, latitude: true }).success).toBe(false);
});

it('devuelve el cliente completo con su CUIT o sin él', () => {
  const client = { ...clientRow, sites: [] };
  expect(clientResponseSchema.safeParse(client).success).toBe(true);
  expect(
    clientResponseSchema.safeParse({ ...client, taxId: null, position: 'Gerente' }).success,
  ).toBe(true);
  expect(clientResponseSchema.safeParse({ ...client, email: 7 }).success).toBe(false);
  expect(clientResponseSchema.safeParse(clientRow).success).toBe(false);
});
