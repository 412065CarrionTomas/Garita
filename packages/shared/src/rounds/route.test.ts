import {
  chainSections,
  defaultRouteInput,
  distanceMeters,
  legCount,
  legEndpoints,
  type LngLat,
  polyline,
  ROUTE_LIMITS,
  type RoundRoute,
  routeFailureReasons,
  routeFailureSchema,
  routeFailuresErrorSchema,
  routeInputSchema,
  routeModes,
  roundRoutePreviewInputSchema,
  roundRoutePreviewResponseSchema,
  roundRouteSchema,
  sectionEndpoints,
  staleLegs,
  validateRouteInput,
} from './route';
import { roundInputSchema } from './schemas';

const a: LngLat = [-64.1, -31.45];
const b: LngLat = [-64.101, -31.451];
const c: LngLat = [-64.102, -31.452];

describe('tramos del recorrido', () => {
  it('cuenta un tramo por par de puntos y suma el regreso cuando es circuito', () => {
    expect(legCount(1, true)).toBe(0);
    expect(legCount(3, false)).toBe(2);
    expect(legCount(3, true)).toBe(3);
    expect(legCount(2, true)).toBe(2);
  });

  it('respeta el orden de la ronda y cierra en el primer punto', () => {
    expect(legEndpoints([a, b, c], true)).toEqual([
      [a, b],
      [b, c],
      [c, a],
    ]);
    expect(legEndpoints([a, b, c], false)).toEqual([
      [a, b],
      [b, c],
    ]);
  });

  it('arma por defecto cada tramo por calles y sin puntos de paso', () => {
    const route = defaultRouteInput(3);
    expect(route.closed).toBe(true);
    expect(route.legs).toHaveLength(3);
    expect(route.legs[0]).toEqual({ waypoints: [], sections: [{ mode: 'streets', via: [] }] });
  });

  it('corta el tramo en secciones en cada punto de paso', () => {
    expect(sectionEndpoints(a, c, [b])).toEqual([
      [a, b],
      [b, c],
    ]);
    expect(polyline(a, [b], c)).toEqual([a, b, c]);
  });
});

describe('validación del recorrido', () => {
  it('exige una sección más que puntos de paso', () => {
    const parsed = routeInputSchema.safeParse({
      closed: false,
      legs: [{ waypoints: [b], sections: [{ mode: 'manual', via: [] }] }],
    });
    expect(parsed.success).toBe(false);
  });

  it('rechaza coordenadas fuera de rango', () => {
    const parsed = routeInputSchema.safeParse({
      closed: false,
      legs: [{ waypoints: [[-200, 0]], sections: [] }],
    });
    expect(parsed.success).toBe(false);
  });

  it('pide tantos tramos como corresponden a los puntos de la ronda', () => {
    const base = {
      name: 'Nocturna',
      checkpointIds: ['p1', 'p2', 'p3'],
      frequencyMinutes: 120,
      windowStartLocal: '22:00',
      windowEndLocal: '06:00',
      graceMinutes: 15,
    };
    expect(roundInputSchema.safeParse({ ...base, route: defaultRouteInput(3) }).success).toBe(true);
    expect(roundInputSchema.safeParse({ ...base, route: defaultRouteInput(2) }).success).toBe(
      false,
    );
    expect(roundInputSchema.safeParse(base).success).toBe(true);
    // Velocidad propia: opcional; la personalizada exige km/h.
    expect(roundInputSchema.safeParse({ ...base, speedProfile: 'vehicle' }).success).toBe(true);
    expect(roundInputSchema.safeParse({ ...base, speedProfile: null }).success).toBe(true);
    // Tal como lo devuelve el listado: null en los dos campos.
    expect(
      roundInputSchema.safeParse({ ...base, speedProfile: null, maxSpeedKmh: null }).data
        ?.maxSpeedKmh,
    ).toBeNull();
    expect(roundInputSchema.safeParse({ ...base, speedProfile: 'custom' }).success).toBe(false);
    expect(
      roundInputSchema.safeParse({ ...base, speedProfile: 'custom', maxSpeedKmh: 40 }).success,
    ).toBe(true);
  });

  it('no deja que el recorrido se aleje más de 25 km del predio', () => {
    const route = defaultRouteInput(2, false);
    expect(validateRouteInput(route, [a, b], a)).toEqual([]);
    route.legs[0]?.sections[0]?.via.push([-63.5, -31.45]);
    expect(validateRouteInput(route, [a, b], a)).toEqual([
      { path: ['legs', 0], message: 'El recorrido no puede alejarse más de 25 km del predio.' },
    ]);
  });
});

describe('tramos desactualizados', () => {
  const route: RoundRoute = {
    v: 1,
    closed: false,
    legs: [
      {
        from: a,
        to: b,
        waypoints: [],
        sections: [{ mode: 'manual', via: [], geometry: [a, b], fallback: false }],
      },
      {
        from: b,
        to: c,
        waypoints: [],
        sections: [{ mode: 'manual', via: [], geometry: [b, c], fallback: false }],
      },
    ],
  };

  it('marca solo los tramos que tocan un punto movido más de 5 m', () => {
    expect(staleLegs(route, [a, b, c])).toEqual([]);
    const moved: LngLat = [b[0] + 0.001, b[1]]; // unos 95 m
    expect(staleLegs(route, [a, moved, c])).toEqual([0, 1]);
    expect(staleLegs(route, [a, b, [c[0] + 0.001, c[1]]])).toEqual([1]);
  });

  it('marca todo si cambió la cantidad de puntos', () => {
    expect(staleLegs(route, [a, b])).toEqual([0, 1]);
  });
});

describe('vista previa de la ronda', () => {
  it('pide al menos dos puntos y un recorrido válido', () => {
    const route = defaultRouteInput(2);
    expect(
      roundRoutePreviewInputSchema.safeParse({ siteId: 'p', checkpointIds: ['a'], route }).success,
    ).toBe(false);
    expect(
      roundRoutePreviewInputSchema.safeParse({ siteId: 'p', checkpointIds: ['a', 'b'], route })
        .success,
    ).toBe(true);
  });

  it('rechaza puntos repetidos y más puntos que el tope', () => {
    const parse = (checkpointIds: string[]) =>
      roundRoutePreviewInputSchema.safeParse({
        siteId: 'p',
        checkpointIds,
        route: defaultRouteInput(checkpointIds.length),
      }).success;
    expect(parse(['a', 'b', 'a'])).toBe(false);
    expect(parse(Array.from({ length: 501 }, (_, i) => `p${String(i)}`))).toBe(false);
  });

  it('acepta un perfil de velocidad válido o nulo y rechaza uno desconocido', () => {
    const base = {
      siteId: 'p',
      checkpointIds: ['a', 'b'],
      route: defaultRouteInput(2),
    };
    expect(
      roundRoutePreviewInputSchema.safeParse({ ...base, speedProfile: 'vehicle' }).success,
    ).toBe(true);
    expect(roundRoutePreviewInputSchema.safeParse({ ...base, speedProfile: null }).success).toBe(
      true,
    );
    expect(
      roundRoutePreviewInputSchema.safeParse({ ...base, speedProfile: 'volador' }).success,
    ).toBe(false);
  });

  it('exige que la respuesta traiga el recorrido y la lista de fallas', () => {
    const route = {
      v: 1,
      closed: false,
      legs: [
        {
          from: a,
          to: b,
          waypoints: [],
          sections: [{ mode: 'streets', via: [], geometry: [a, b], fallback: true }],
        },
      ],
    };
    expect(roundRoutePreviewResponseSchema.safeParse({ route, failures: [] }).success).toBe(true);
    expect(roundRoutePreviewResponseSchema.safeParse({ route }).success).toBe(false);
    expect(
      roundRoutePreviewResponseSchema.safeParse({
        route,
        failures: [{ leg: 0, section: 0, reason: 'otro' }],
      }).success,
    ).toBe(false);
  });
});

describe('recorrido guardado', () => {
  const streetSection = {
    mode: 'streets' as const,
    via: [],
    geometry: [a, b],
    fallback: false,
  };
  const validRoute = {
    v: 1,
    closed: true,
    legs: [{ from: a, to: b, waypoints: [], sections: [streetSection] }],
  };

  it('acepta una versión con tramos y geometría válidos, o sin tramos (ronda de un punto)', () => {
    expect(roundRouteSchema.safeParse(validRoute).success).toBe(true);
    expect(roundRouteSchema.safeParse({ ...validRoute, legs: [] }).success).toBe(true);
  });

  it('rechaza una versión de otro formato, un tramo sin secciones o con geometría de un punto', () => {
    expect(roundRouteSchema.safeParse({ ...validRoute, v: 2 }).success).toBe(false);
    expect(
      roundRouteSchema.safeParse({
        ...validRoute,
        legs: [{ ...validRoute.legs[0], sections: [] }],
      }).success,
    ).toBe(false);
    expect(
      roundRouteSchema.safeParse({
        ...validRoute,
        legs: [{ ...validRoute.legs[0], sections: [{ ...streetSection, geometry: [a] }] }],
      }).success,
    ).toBe(false);
  });

  it('exige el indicador de respaldo recto y coordenadas de origen y destino', () => {
    const { fallback: _omitted, ...withoutFallback } = streetSection;
    expect(
      roundRouteSchema.safeParse({
        ...validRoute,
        legs: [{ ...validRoute.legs[0], sections: [withoutFallback] }],
      }).success,
    ).toBe(false);
    expect(
      roundRouteSchema.safeParse({
        ...validRoute,
        legs: [{ ...validRoute.legs[0], from: [-200, -31] }],
      }).success,
    ).toBe(false);
  });

  it('expone los modos de sección y las causas de falla con sus valores', () => {
    expect(routeModes).toEqual(['streets', 'manual']);
    expect(routeFailureReasons).toEqual([
      'unreachable_point',
      'no_route',
      'skipped',
      'rate_limited',
      'unavailable',
      'not_configured',
    ]);
  });

  it('valida cada falla por tramo y sección, con una causa conocida', () => {
    expect(routeFailureSchema.safeParse({ leg: 0, section: 1, reason: 'no_route' }).success).toBe(
      true,
    );
    expect(routeFailureSchema.safeParse({ leg: -1, section: 0, reason: 'no_route' }).success).toBe(
      false,
    );
    expect(routeFailureSchema.safeParse({ leg: 0, section: 1.5, reason: 'no_route' }).success).toBe(
      false,
    );
    expect(routeFailureSchema.safeParse({ leg: 0, section: 0, reason: 'otra' }).success).toBe(
      false,
    );
  });

  it('pide un mensaje y al menos una falla en el 422 de guardado', () => {
    const failure = { leg: 0, section: 0, reason: 'rate_limited' };
    const ok = routeFailuresErrorSchema.safeParse({ message: 'No se pudo', failures: [failure] });
    expect(ok.success).toBe(true);
    expect(routeFailuresErrorSchema.safeParse({ message: 'x', failures: [] }).success).toBe(false);
    expect(routeFailuresErrorSchema.safeParse({ failures: [failure] }).success).toBe(false);
  });

  it('publica los límites que usan la API y el panel', () => {
    expect(ROUTE_LIMITS.requestCoordinates).toBe(ROUTE_LIMITS.viaPerSection + 2);
    expect(ROUTE_LIMITS.pointsPerRoute).toBe(500);
    expect(ROUTE_LIMITS.maxMetersFromSite).toBe(25_000);
    expect(ROUTE_LIMITS.staleMeters).toBe(5);
    expect(ROUTE_LIMITS.geometryPerSection).toBe(5000);
    expect(ROUTE_LIMITS.waypointsPerLeg).toBe(10);
  });
});

describe('geometría y tramos sin puntos', () => {
  it('mide la distancia en metros entre dos puntos', () => {
    expect(distanceMeters(a, a)).toBe(0);
    const meters = distanceMeters(a, b);
    expect(meters).toBeGreaterThan(140);
    expect(meters).toBeLessThan(160);
  });

  it('no arma tramos con menos de dos puntos', () => {
    expect(legEndpoints([], true)).toEqual([]);
    expect(legEndpoints([a], true)).toEqual([]);
  });

  it('avisa si la cantidad de tramos no corresponde a los puntos', () => {
    const route = defaultRouteInput(2, false);
    expect(validateRouteInput({ ...route, legs: [] }, [a, b], a)).toEqual([
      { path: ['legs'], message: 'El recorrido debe tener 1 tramos para estos puntos.' },
    ]);
  });
});

describe('cadenas de secciones por calles', () => {
  // Cada sección arranca donde termina la anterior: forman una cadena que se pide de una vez.
  const chained = [
    [a, b],
    [b, c],
    [c, a],
  ];

  it('une en un solo pedido las secciones sin caché que siguen una a la otra', () => {
    expect(chainSections(chained, [false, false, false])).toEqual([[0, 1, 2]]);
  });

  it('corta la cadena en las secciones ya resueltas y las omite', () => {
    expect(chainSections(chained, [false, true, false])).toEqual([[0], [2]]);
    expect(chainSections(chained, [true, false, false])).toEqual([[1, 2]]);
    expect(chainSections(chained, [true, true, true])).toEqual([]);
  });

  it('separa las secciones que no empiezan donde termina la anterior', () => {
    const apart = [
      [a, b],
      [c, a],
    ];
    expect(chainSections(apart, [false, false])).toEqual([[0], [1]]);
  });

  it('no encadena secciones vacías, que no tienen inicio ni fin', () => {
    expect(chainSections([[], [a, b]], [false, false])).toEqual([[0], [1]]);
    expect(chainSections([[a, b], []], [false, false])).toEqual([[0], [1]]);
  });

  it('respeta el tope de puntos por pedido al armar una cadena', () => {
    // Cada sección de dos puntos suma uno nuevo a la cadena: 49 secciones suman 50 puntos.
    const points = Array.from({ length: 60 }, (_, i) => [-64 - i / 1000, -31] as LngLat);
    const sections = points.slice(0, -1).map((p, i) => [p, points[i + 1] ?? p]);
    const chains = chainSections(
      sections,
      sections.map(() => false),
    );
    expect(chains.map((chain) => chain.length)).toEqual([49, 10]);
    expect(chains[1]?.[0]).toBe(49);
  });
});
