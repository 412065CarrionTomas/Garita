import { z } from 'zod';
import { speedProfileSchema } from './marcas/types';
import { pageNumberSchema, pageSizeSchema, sortDirectionSchema } from './pagination';

export const recordStatusSchema = z.enum(['active', 'inactive']);

const CUIT_WEIGHTS = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
/** CUIT de 11 dígitos, sin separadores, con dígito verificador correcto. */
export function isValidCuit(digits: string): boolean {
  if (!/^\d{11}$/.test(digits)) return false;
  const sum = CUIT_WEIGHTS.reduce((total, weight, i) => total + weight * Number(digits[i]), 0);
  return (11 - (sum % 11)) % 11 === Number(digits[10]);
}
export function formatCuit(taxId: string): string {
  return taxId.replace(/^(\d{2})(\d{8})(\d)$/, '$1-$2-$3');
}

const personName = (message: string) => z.string().trim().min(2, message).max(60, message);
export const clientInputSchema = z.object({
  name: z.string().trim().min(1, 'Ingresá el nombre o la razón social').max(200),
  firstName: personName('El nombre debe tener entre 2 y 60 caracteres'),
  lastName: personName('El apellido debe tener entre 2 y 60 caracteres'),
  position: z.string().trim().max(80, 'El cargo admite hasta 80 caracteres').optional(),
  phone: z
    .string()
    .trim()
    .regex(/^\+?[0-9 ().-]{7,30}$/, 'Ingresá un teléfono válido'),
  /** Recibe la invitación y es el inicio de sesión de la persona en el portal. */
  email: z.email('Ingresá un correo válido').max(320).toLowerCase(),
  /** Se guarda solo con dígitos para que el índice único no dependa de los guiones. */
  taxId: z
    .string()
    .transform((value) => value.replace(/[\s.-]/g, ''))
    .refine((value) => value === '' || isValidCuit(value), 'Ingresá un CUIT válido de 11 dígitos')
    .optional(),
});
/** `none`: el cliente no tiene una persona de contacto con acceso. */
export const clientAccessSchema = z.enum(['restored', 'invited', 'failed', 'none']);
export const clientListQuerySchema = z.object({
  estado: z.preprocess(
    (value) => (value === '' ? undefined : value),
    recordStatusSchema.optional(),
  ),
  buscar: z.string().trim().max(100).optional(),
  orden: z
    .enum(['nombre', 'recientes', 'contacto', 'telefono', 'predios', 'estado'])
    .default('nombre'),
  sentido: sortDirectionSchema,
  pagina: pageNumberSchema,
  porPagina: pageSizeSchema,
});
export const siteInputSchema = z
  .object({
    clientId: z.string().min(1),
    name: z.string().trim().min(1).max(200),
    address: z.string().trim().min(1).max(500),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    accessInstructions: z.string().max(2000).optional(),
    observations: z.string().max(4000).optional(),
  })
  .refine(({ latitude, longitude }) => latitude !== 0 || longitude !== 0, {
    message: 'Ubicá el predio antes de guardar',
    path: ['latitude'],
  });
export const siteListQuerySchema = z.object({
  cliente: z.preprocess((value) => (value === '' ? undefined : value), z.string().optional()),
  estado: z.preprocess(
    (value) => (value === '' ? undefined : value),
    recordStatusSchema.optional(),
  ),
});
export const supervisorAssignmentSchema = z.object({
  supervisorIds: z
    .array(z.string().min(1))
    .refine((ids) => new Set(ids).size === ids.length, 'No se permiten supervisores duplicados'),
});
export const clientListItemSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  firstName: z.string(),
  lastName: z.string(),
  position: z.string().nullable(),
  phone: z.string(),
  email: z.string(),
  taxId: z.string().nullable(),
  status: recordStatusSchema,
  /** Al supervisor solo se le cuentan los predios que supervisa. */
  _count: z.object({ sites: z.number() }),
});
export const clientsPageSchema = z.object({
  items: z.array(clientListItemSchema),
  pagina: z.number(),
  total: z.number(),
  paginas: z.number(),
  /** Conteos por estado con la búsqueda aplicada, sin el filtro de estado. */
  resumen: z.object({ active: z.number(), inactive: z.number() }),
});
export const siteResponseSchema = z.looseObject({
  id: z.string(),
  clientId: z.string(),
  client: z.looseObject({ id: z.string(), name: z.string() }).optional(),
  name: z.string(),
  address: z.string(),
  latitude: z.union([z.number(), z.string()]),
  longitude: z.union([z.number(), z.string()]),
  status: recordStatusSchema,
  accessInstructions: z.string().nullable().optional(),
  observations: z.string().nullable().optional(),
  supervisors: z.array(z.looseObject({ user: z.looseObject({ id: z.string() }) })).optional(),
  hasActiveSupervisor: z.boolean().optional(),
  maxSpeedProfile: speedProfileSchema.optional(),
  maxSpeedKmh: z.number().optional(),
  _count: z.looseObject({ sites: z.number() }).optional(),
});
export const sitesResponseSchema = z.array(siteResponseSchema);
export const clientResponseSchema = z.looseObject({
  id: z.string(),
  name: z.string(),
  firstName: z.string(),
  lastName: z.string(),
  position: z.string().nullable(),
  phone: z.string(),
  email: z.string(),
  taxId: z.string().nullable(),
  status: recordStatusSchema,
  sites: sitesResponseSchema,
});
export type ClientAccess = z.infer<typeof clientAccessSchema>;
export type ClientInput = z.infer<typeof clientInputSchema>;
export type SiteInput = z.infer<typeof siteInputSchema>;
