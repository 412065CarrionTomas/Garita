import { EventEmitter } from 'node:events';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { createAdapter } from '@socket.io/redis-adapter';
import Redis from 'ioredis';
import type { Env } from '../../config/env';
import type { FirebaseIdentityProvider } from '../auth/auth.types';
import type { PrismaService } from '../prisma/prisma.service';
import { RealtimeGateway } from './realtime.gateway';

jest.mock('ioredis', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('@socket.io/redis-adapter', () => ({ createAdapter: jest.fn() }));

type GatewaySocket = Parameters<RealtimeGateway['handleConnection']>[0];
type GatewayServer = Parameters<RealtimeGateway['afterInit']>[0];

const createSocket = (auth: unknown = {}, rooms: string[] = []) => {
  const roomSet = new Set(['socket-id', ...rooms]);
  return {
    handshake: { auth },
    data: {} as { userId?: string; companyId?: string },
    rooms: roomSet,
    disconnect: jest.fn(),
    join: jest.fn((room: string) => {
      roomSet.add(room);
      return Promise.resolve();
    }),
    leave: jest.fn((room: string) => {
      roomSet.delete(room);
      return Promise.resolve();
    }),
    once: jest.fn(),
  };
};

type FakeSocket = ReturnType<typeof createSocket>;
const asSocket = (socket: FakeSocket) => socket as unknown as GatewaySocket;

const createServer = (sockets: FakeSocket[] = []) => {
  const server = {
    on: jest.fn(),
    sockets: new Map(sockets.map((socket, index) => [String(index), socket])),
    adapter: undefined as unknown,
  };
  return { server, asServer: server as unknown as GatewayServer };
};

const createConfig = (redisEnabled: boolean) =>
  ({
    get: jest.fn((key: string) =>
      key === 'SOCKET_REDIS_ADAPTER_ENABLED' ? redisEnabled : undefined,
    ),
    getOrThrow: jest.fn(() => 'redis://localhost:6379'),
  }) as unknown as ConfigService<Env, true>;

const createPrisma = (user: unknown, sites: { id: string }[] = []) => {
  const userFindUnique = jest.fn().mockResolvedValue(user);
  const siteFindMany = jest.fn().mockResolvedValue(sites);
  const prisma = {
    systemPrisma: { user: { findUnique: userFindUnique }, site: { findMany: siteFindMany } },
  } as unknown as PrismaService;
  return { prisma, userFindUnique, siteFindMany };
};

const createIdentity = (verifyIdToken = jest.fn().mockResolvedValue({ uid: 'firebase-uid' })) =>
  ({ verifyIdToken }) as unknown as FirebaseIdentityProvider;

const createRedisClient = (status: string) =>
  Object.assign(new EventEmitter(), {
    status,
    quit: jest.fn().mockResolvedValue('OK'),
    duplicate: jest.fn(),
  });

// Cada gateway arrancado se destruye al cerrar el test, aunque una aserción falle antes.
const startedGateways: RealtimeGateway[] = [];
const createGateway = (...args: ConstructorParameters<typeof RealtimeGateway>) => {
  const gateway = new RealtimeGateway(...args);
  startedGateways.push(gateway);
  return gateway;
};

describe('RealtimeGateway', () => {
  beforeEach(() => {
    jest.mocked(Redis).mockReset();
    jest.mocked(createAdapter).mockReset();
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    for (const gateway of startedGateways.splice(0)) await gateway.onModuleDestroy();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('handleConnection', () => {
    it('desconecta el socket si el handshake no trae token', async () => {
      const { prisma, userFindUnique } = createPrisma(null);
      const verifyIdToken = jest.fn().mockResolvedValue({ uid: 'firebase-uid' });
      const identity = createIdentity(verifyIdToken);
      const gateway = createGateway(prisma, createConfig(false), identity);
      const socket = createSocket({ token: '   ' });

      await gateway.handleConnection(asSocket(socket));

      expect(socket.disconnect).toHaveBeenCalledWith(true);
      expect(verifyIdToken).not.toHaveBeenCalled();
      expect(userFindUnique).not.toHaveBeenCalled();
    });

    it('desconecta el socket si el token no es válido', async () => {
      const { prisma } = createPrisma(null);
      const identity = createIdentity(jest.fn().mockRejectedValue(new Error('token expirado')));
      const gateway = createGateway(prisma, createConfig(false), identity);
      const socket = createSocket({ token: 'token-vencido' });

      await gateway.handleConnection(asSocket(socket));

      expect(socket.disconnect).toHaveBeenCalledWith(true);
      expect(socket.data).toEqual({});
    });

    it.each([
      ['un usuario inexistente', null],
      [
        'un usuario inactivo',
        { id: 'user-1', companyId: 'company-1', role: 'admin', status: 'deactivated' },
      ],
      ['un vigilador', { id: 'user-1', companyId: 'company-1', role: 'guard', status: 'active' }],
      ['un cliente', { id: 'user-1', companyId: 'company-1', role: 'client', status: 'active' }],
    ])('desconecta el socket para %s', async (_label, user) => {
      const { prisma, userFindUnique } = createPrisma(user);
      const verifyIdToken = jest.fn().mockResolvedValue({ uid: 'firebase-uid' });
      const identity = createIdentity(verifyIdToken);
      const gateway = createGateway(prisma, createConfig(false), identity);
      const socket = createSocket({ token: 'token-valido' });

      await gateway.handleConnection(asSocket(socket));

      expect(verifyIdToken).toHaveBeenCalledWith('token-valido');
      expect(userFindUnique).toHaveBeenCalledWith({
        where: { firebaseUid: 'firebase-uid' },
        select: { id: true, companyId: true, role: true, status: true },
      });
      expect(socket.disconnect).toHaveBeenCalledWith(true);
      expect(socket.data).toEqual({});
      expect(socket.join).not.toHaveBeenCalled();
    });

    it('asocia el supervisor a sus predios y une el socket a sus rooms', async () => {
      const { prisma, siteFindMany } = createPrisma(
        { id: 'user-1', companyId: 'company-1', role: 'supervisor', status: 'active' },
        [{ id: 'site-1' }],
      );
      const gateway = createGateway(prisma, createConfig(false), createIdentity());
      const socket = createSocket({ token: 'token-valido' });

      await gateway.handleConnection(asSocket(socket));

      expect(socket.disconnect).not.toHaveBeenCalled();
      expect(socket.data).toEqual({ userId: 'user-1', companyId: 'company-1' });
      expect(siteFindMany).toHaveBeenCalledWith({
        where: { companyId: 'company-1', supervisors: { some: { userId: 'user-1' } } },
        select: { id: true },
      });
      expect(socket.rooms.has('site:site-1')).toBe(true);
    });

    it('une al administrador a todos los predios de su empresa', async () => {
      const { prisma, siteFindMany } = createPrisma(
        { id: 'admin-1', companyId: 'company-1', role: 'admin', status: 'active' },
        [{ id: 'site-1' }, { id: 'site-2' }],
      );
      const gateway = createGateway(prisma, createConfig(false), createIdentity());
      const socket = createSocket({ token: 'token-valido' });

      await gateway.handleConnection(asSocket(socket));

      expect(siteFindMany).toHaveBeenCalledWith({
        where: { companyId: 'company-1' },
        select: { id: true },
      });
      expect(socket.rooms.has('site:site-1')).toBe(true);
      expect(socket.rooms.has('site:site-2')).toBe(true);
    });
  });

  describe('refreshRooms', () => {
    it('no consulta nada si el socket todavía no está autenticado', async () => {
      const { prisma, userFindUnique } = createPrisma(null);
      const gateway = createGateway(prisma, createConfig(false), createIdentity());
      const socket = createSocket();

      await gateway.refreshRooms(asSocket(socket));

      expect(userFindUnique).not.toHaveBeenCalled();
      expect(socket.join).not.toHaveBeenCalled();
    });

    it('desconecta el socket si el usuario fue desactivado mientras tanto', async () => {
      const { prisma, siteFindMany } = createPrisma({ role: 'supervisor', status: 'deactivated' });
      const gateway = createGateway(prisma, createConfig(false), createIdentity());
      const socket = createSocket({}, ['site:site-1']);
      socket.data = { userId: 'user-1', companyId: 'company-1' };

      await gateway.refreshRooms(asSocket(socket));

      expect(socket.disconnect).toHaveBeenCalledWith(true);
      expect(siteFindMany).not.toHaveBeenCalled();
      expect(socket.rooms.has('site:site-1')).toBe(true);
    });

    it('saca de las rooms los predios que ya no le corresponden y conserva las demás', async () => {
      const { prisma } = createPrisma({ role: 'supervisor', status: 'active' }, [{ id: 'site-2' }]);
      const gateway = createGateway(prisma, createConfig(false), createIdentity());
      const socket = createSocket({}, ['site:site-1', 'site:site-2']);
      socket.data = { userId: 'user-1', companyId: 'company-1' };

      await gateway.refreshRooms(asSocket(socket));

      expect(socket.leave).toHaveBeenCalledWith('site:site-1');
      expect(socket.leave).not.toHaveBeenCalledWith('site:site-2');
      expect(socket.disconnect).not.toHaveBeenCalled();
      expect(socket.rooms.has('site:site-1')).toBe(false);
      expect(socket.rooms.has('site:site-2')).toBe(true);
      expect(socket.rooms.has('socket-id')).toBe(true);
    });
  });

  describe('afterInit sin adaptador Redis', () => {
    it('refresca las rooms de los sockets conectados cada 60 segundos', async () => {
      jest.useFakeTimers();
      const socket = createSocket({}, []);
      socket.data = { userId: 'user-1', companyId: 'company-1' };
      const { prisma, siteFindMany } = createPrisma({ role: 'admin', status: 'active' }, [
        { id: 'site-9' },
      ]);
      const gateway = createGateway(prisma, createConfig(false), createIdentity());
      const { asServer } = createServer([socket]);

      await gateway.afterInit(asServer);
      expect(siteFindMany).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(60_000);

      expect(siteFindMany).toHaveBeenCalledTimes(1);
      expect(socket.rooms.has('site:site-9')).toBe(true);
      await gateway.onModuleDestroy();
    });

    it('registra el error de un refresco fallido y sigue con el resto de los sockets', async () => {
      jest.useFakeTimers();
      const failing = createSocket({}, []);
      failing.data = { userId: 'user-1', companyId: 'company-1' };
      const healthy = createSocket({}, []);
      healthy.data = { userId: 'user-2', companyId: 'company-1' };
      const { prisma, userFindUnique, siteFindMany } = createPrisma(
        { role: 'admin', status: 'active' },
        [{ id: 'site-3' }],
      );
      userFindUnique.mockRejectedValueOnce(new Error('base caída'));
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const gateway = createGateway(prisma, createConfig(false), createIdentity());
      const { asServer } = createServer([failing, healthy]);

      await gateway.afterInit(asServer);
      await jest.advanceTimersByTimeAsync(60_000);

      expect(error).toHaveBeenCalledWith('base caída');
      expect(siteFindMany).toHaveBeenCalledTimes(1);
      expect(healthy.rooms.has('site:site-3')).toBe(true);
      await gateway.onModuleDestroy();
    });

    it('usa un mensaje genérico si el refresco falla con algo que no es un Error', async () => {
      jest.useFakeTimers();
      const socket = createSocket({}, []);
      socket.data = { userId: 'user-1', companyId: 'company-1' };
      const { prisma, userFindUnique } = createPrisma(null);
      userFindUnique.mockRejectedValueOnce('fallo sin detalle');
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const gateway = createGateway(prisma, createConfig(false), createIdentity());
      const { asServer } = createServer([socket]);

      await gateway.afterInit(asServer);
      await jest.advanceTimersByTimeAsync(60_000);

      expect(error).toHaveBeenCalledWith('No se actualizaron las rooms');
      await gateway.onModuleDestroy();
    });

    it('registra conexiones y desconexiones de sockets', async () => {
      const debug = jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
      const { prisma } = createPrisma(null);
      const gateway = createGateway(prisma, createConfig(false), createIdentity());
      const { server, asServer } = createServer();

      await gateway.afterInit(asServer);

      const [eventName, onConnection] = (server.on.mock.calls[0] ?? []) as [unknown, unknown];
      expect(eventName).toBe('connection');
      const socket = createSocket();
      server.sockets.set('new', socket);
      (onConnection as (connected: GatewaySocket) => void)(asSocket(socket));
      expect(debug).toHaveBeenCalledWith({ event: 'realtime.connected', activeConnections: 1 });

      const [disconnectEvent, onDisconnect] = (socket.once.mock.calls[0] ?? []) as [
        unknown,
        unknown,
      ];
      expect(disconnectEvent).toBe('disconnect');
      server.sockets.delete('new');
      (onDisconnect as () => void)();
      expect(debug).toHaveBeenCalledWith({ event: 'realtime.disconnected', activeConnections: 0 });
      await gateway.onModuleDestroy();
    });
  });

  describe('afterInit con adaptador Redis', () => {
    it('conecta publicador y suscriptor y usa el adaptador de Socket.IO', async () => {
      const publisher = createRedisClient('ready');
      const subscriber = createRedisClient('ready');
      publisher.duplicate.mockReturnValue(subscriber);
      jest.mocked(Redis).mockImplementation(() => publisher as unknown as Redis);
      const adapter = { name: 'redis-adapter' };
      jest
        .mocked(createAdapter)
        .mockReturnValue((() => adapter) as unknown as ReturnType<typeof createAdapter>);
      const { prisma } = createPrisma(null);
      const gateway = createGateway(prisma, createConfig(true), createIdentity());
      const { server, asServer } = createServer();

      await gateway.afterInit(asServer);

      expect(Redis).toHaveBeenCalledWith('redis://localhost:6379');
      expect(createAdapter).toHaveBeenCalledWith(publisher, subscriber);
      expect(server.adapter).toBe(adapter);
      await gateway.onModuleDestroy();
    });

    it('espera a que Redis esté listo antes de iniciar el adaptador', async () => {
      const publisher = createRedisClient('connecting');
      const subscriber = createRedisClient('connecting');
      publisher.duplicate.mockReturnValue(subscriber);
      jest.mocked(Redis).mockImplementation(() => publisher as unknown as Redis);
      jest
        .mocked(createAdapter)
        .mockReturnValue((() => ({})) as unknown as ReturnType<typeof createAdapter>);
      const { prisma } = createPrisma(null);
      const gateway = createGateway(prisma, createConfig(true), createIdentity());
      const { asServer } = createServer();

      const starting = gateway.afterInit(asServer);
      publisher.emit('ready');
      subscriber.emit('ready');
      await expect(starting).resolves.toBeUndefined();
      await gateway.onModuleDestroy();
    });

    it('falla si Redis no puede conectarse y registra el error', async () => {
      const publisher = createRedisClient('connecting');
      const subscriber = createRedisClient('connecting');
      publisher.duplicate.mockReturnValue(subscriber);
      jest.mocked(Redis).mockImplementation(() => publisher as unknown as Redis);
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const { prisma } = createPrisma(null);
      const gateway = createGateway(prisma, createConfig(true), createIdentity());
      const { asServer } = createServer();

      const starting = gateway.afterInit(asServer);
      subscriber.emit('error', new Error('ECONNREFUSED'));

      await expect(starting).rejects.toThrow('ECONNREFUSED');
      expect(error).toHaveBeenCalledWith('ECONNREFUSED');
    });

    it('registra los errores de publicador y suscriptor mientras están activos', async () => {
      const publisher = createRedisClient('ready');
      const subscriber = createRedisClient('ready');
      publisher.duplicate.mockReturnValue(subscriber);
      jest.mocked(Redis).mockImplementation(() => publisher as unknown as Redis);
      jest
        .mocked(createAdapter)
        .mockReturnValue((() => ({})) as unknown as ReturnType<typeof createAdapter>);
      const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const { prisma } = createPrisma(null);
      const gateway = createGateway(prisma, createConfig(true), createIdentity());
      const { asServer } = createServer();

      await gateway.afterInit(asServer);
      publisher.emit('error', new Error('publicador caído'));
      subscriber.emit('error', new Error('suscriptor caído'));

      expect(error).toHaveBeenCalledWith('publicador caído');
      expect(error).toHaveBeenCalledWith('suscriptor caído');
      await gateway.onModuleDestroy();
    });
  });

  describe('onModuleDestroy', () => {
    it('detiene el refresco y cierra publicador y suscriptor', async () => {
      jest.useFakeTimers();
      const publisher = createRedisClient('ready');
      const subscriber = createRedisClient('ready');
      publisher.duplicate.mockReturnValue(subscriber);
      jest.mocked(Redis).mockImplementation(() => publisher as unknown as Redis);
      jest
        .mocked(createAdapter)
        .mockReturnValue((() => ({})) as unknown as ReturnType<typeof createAdapter>);
      // Con un socket conectado, un refresco que siguiera activo consultaría los predios.
      const socket = createSocket({}, []);
      socket.data = { userId: 'user-1', companyId: 'company-1' };
      const { prisma, siteFindMany } = createPrisma({ role: 'admin', status: 'active' }, [
        { id: 'site-1' },
      ]);
      const gateway = createGateway(prisma, createConfig(true), createIdentity());
      const { asServer } = createServer([socket]);
      await gateway.afterInit(asServer);

      await gateway.onModuleDestroy();
      await jest.advanceTimersByTimeAsync(60_000);

      expect(publisher.quit).toHaveBeenCalledTimes(1);
      expect(subscriber.quit).toHaveBeenCalledTimes(1);
      expect(siteFindMany).not.toHaveBeenCalled();
      expect(jest.getTimerCount()).toBe(0);
    });

    it('termina sin error si nunca se inició el adaptador ni el refresco', async () => {
      const { prisma } = createPrisma(null);
      const gateway = createGateway(prisma, createConfig(false), createIdentity());

      await expect(gateway.onModuleDestroy()).resolves.toBeUndefined();
    });
  });
});
