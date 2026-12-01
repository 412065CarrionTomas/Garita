import { clientInputSchema, formatCuit, siteInputSchema } from './sites';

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
