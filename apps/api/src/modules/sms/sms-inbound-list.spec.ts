import { SmsInboundService } from './sms-inbound.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { PanicService } from '../panic/panic.service';

const at = (iso: string) => new Date(iso);
const row = (id: string, shiftId: string | null, receivedAt: string) => ({
  id,
  provider: 'http',
  messageId: id,
  fromOriginal: '+5493515200104',
  fromNormalized: '3515200104',
  text: 'GARITA PANICO',
  receivedAt: at(receivedAt),
  gatewayReceivedAt: at(receivedAt),
  result: 'valid',
  alertId: null,
  alert: null as null | object,
  shiftId,
});

describe('SmsInboundService.list', () => {
  // Una base y un servicio nuevos por prueba: los mocks no se comparten entre tests.
  function setup() {
    const db = {
      smsInbound: { findMany: jest.fn(), count: jest.fn() },
      shift: { findMany: jest.fn() },
      user: { findMany: jest.fn() },
    };
    const service = new SmsInboundService(
      { tenantPrisma: db } as unknown as PrismaService,
      {} as PanicService,
      { now: () => new Date() },
    );
    return { db, service };
  }

  it('busca por palabra, pagina y nombra al vigilador asignado cuando llegó el SMS', async () => {
    const { db, service } = setup();
    db.smsInbound.findMany.mockResolvedValue([
      row('a', 'shift-1', '2026-11-20T10:00:00Z'),
      row('b', null, '2026-11-20T11:00:00Z'),
      {
        ...row('c', 'shift-1', '2026-11-20T13:00:00Z'),
        alertId: 'alert',
        alert: { site: { name: 'Predio Norte' }, guard: { firstName: 'Ana', lastName: 'Gómez' } },
      },
    ]);
    // Conteos por estado: valid, unverified, unknown.
    for (const n of [4, 2, 1]) db.smsInbound.count.mockResolvedValueOnce(n);
    db.shift.findMany.mockResolvedValue([
      {
        id: 'shift-1',
        site: { name: 'Predio Norte' },
        assignments: [
          // El relevo crea una asignación nueva; la anterior queda inactiva con el mismo fin.
          { guardId: 'g-old', createdAt: at('2026-11-20T08:00:00Z') },
          { guardId: 'g-new', createdAt: at('2026-11-20T12:00:00Z') },
        ],
      },
    ]);
    db.user.findMany.mockResolvedValue([
      { id: 'g-old', firstName: 'Bruno', lastName: 'Paz' },
      { id: 'g-new', firstName: 'Ana', lastName: 'Gómez' },
    ]);
    const page = await service.list({
      buscar: ' ayuda  tranquera ',
      orden: 'origen',
      sentido: 'asc',
      pagina: 2,
      porPagina: 10,
    });
    const args = (db.smsInbound.findMany.mock.calls as unknown[][])[0]?.[0] as {
      where: { AND: unknown[] };
      skip: number;
      take: number;
      orderBy: object[];
    };
    expect(args.where.AND).toHaveLength(2);
    // El turno se busca solo para el SMS sin alerta, y con todas sus asignaciones.
    const shiftArgs = (db.shift.findMany.mock.calls as unknown[][])[0]?.[0] as {
      where: unknown;
      select: { assignments: { where?: unknown } };
    };
    expect(shiftArgs.where).toEqual({ id: { in: ['shift-1'] } });
    expect(shiftArgs.select.assignments.where).toBeUndefined();
    expect(args).toMatchObject({ skip: 10, take: 10 });
    expect(args.orderBy[0]).toEqual({ fromNormalized: 'asc' });
    expect(page.items.map((item) => item.sender)).toEqual([
      { guardName: 'Bruno Paz', siteName: 'Predio Norte' },
      null,
      { guardName: 'Ana Gómez', siteName: 'Predio Norte' },
    ]);
    expect(page).toMatchObject({
      pageSize: 10,
      total: 7,
      resumen: { valid: 4, unverified: 2, unknown: 1 },
    });
  });

  it('ordena por estado, cuenta solo el estado pedido y resuelve remitentes sin alerta', async () => {
    const { db, service } = setup();
    db.smsInbound.findMany.mockResolvedValue([
      row('sin-turno', null, '2026-11-20T10:00:00Z'),
      row('turno-tardio', 'shift-2', '2026-11-20T09:00:00Z'),
      row('sin-guardia', 'shift-3', '2026-11-20T12:00:00Z'),
      row('turno-borrado', 'shift-gone', '2026-11-20T12:30:00Z'),
    ]);
    for (const n of [4, 2, 2]) db.smsInbound.count.mockResolvedValueOnce(n);
    db.shift.findMany.mockResolvedValue([
      {
        id: 'shift-2',
        site: { name: 'Predio Sur' },
        // La asignación llegó después del SMS: vale la primera del turno.
        assignments: [{ guardId: 'g-late', createdAt: at('2026-11-21T08:00:00Z') }],
      },
      {
        id: 'shift-3',
        site: { name: 'Predio Oeste' },
        assignments: [{ guardId: null, createdAt: at('2026-11-19T08:00:00Z') }],
      },
    ]);
    db.user.findMany.mockResolvedValue([{ id: 'g-late', firstName: 'Caro', lastName: 'Ruiz' }]);

    const page = await service.list({
      estado: 'unknown',
      orden: 'estado',
      sentido: 'asc',
      pagina: 1,
      porPagina: 10,
    });

    const args = (db.smsInbound.findMany.mock.calls as unknown[][])[0]?.[0] as {
      where: { result: string };
      orderBy: object[];
    };
    expect(args.where.result).toBe('unknown');
    expect(args.orderBy[0]).toEqual({ result: 'asc' });
    expect(page.total).toBe(2);
    expect(page.items.map((item) => item.sender)).toEqual([
      null,
      { guardName: 'Caro Ruiz', siteName: 'Predio Sur' },
      { guardName: null, siteName: 'Predio Oeste' },
      null,
    ]);
  });
});
