import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiOkResponse,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import {
  markNoticesSeenRequestSchema,
  markNoticesSeenResponseSchema,
  NOTICE_KINDS,
  noticesQuerySchema,
} from '@garita/shared';
import { z } from 'zod';
import type { AuthenticatedUser } from '../auth/auth.types';
import { CurrentUser, Roles } from '../auth/auth.decorators';
import { NoticesService } from './notices.service';

@ApiTags('Avisos')
@ApiBearerAuth()
@Controller('avisos')
@Roles('admin', 'supervisor')
export class NoticesController {
  constructor(private readonly notices: NoticesService) {}

  @Get()
  @ApiOperation({ summary: 'Lista avisos y cantidad abierta' })
  @ApiQuery({ name: 'estado', required: false })
  @ApiQuery({ name: 'tipo', required: false })
  @ApiQuery({ name: 'predio', required: false })
  @ApiQuery({ name: 'turno', required: false })
  @ApiQuery({ name: 'visto', required: false, enum: ['no'], description: 'no: solo sin ver' })
  @ApiQuery({ name: 'pagina', required: false })
  @ApiQuery({ name: 'porPagina', required: false, description: 'Sin él vienen todos' })
  list(@Query() raw: unknown, @CurrentUser() user: AuthenticatedUser) {
    const parsed = z
      .object({
        estado: z.string().optional(),
        tipo: z.string().optional(),
        predio: z.string().optional(),
        turno: z.string().optional(),
        visto: z.string().optional(),
        pagina: z.string().optional(),
        porPagina: z.string().optional(),
      })
      .strict()
      .safeParse(raw);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    const query = noticesQuerySchema.safeParse({
      status: parsed.data.estado,
      kind: parsed.data.tipo,
      siteId: parsed.data.predio,
      shiftId: parsed.data.turno,
      seen: parsed.data.visto,
      page: parsed.data.pagina,
      pageSize: parsed.data.porPagina,
    });
    if (!query.success) throw new BadRequestException(query.error.issues);
    return this.notices.list(query.data, user.userId, user);
  }

  @Post('marcar-vistos')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Marca como vistos, para el usuario actual, los avisos abiertos de los filtros',
  })
  @ApiBody({
    schema: {
      type: 'object',
      properties: { kind: { type: 'string', enum: [...NOTICE_KINDS] }, siteId: { type: 'string' } },
    },
  })
  @ApiOkResponse({ standardSchema: markNoticesSeenResponseSchema })
  markAllSeen(@Body() raw: unknown, @CurrentUser() user: AuthenticatedUser) {
    const parsed = markNoticesSeenRequestSchema.safeParse(raw);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    return this.notices.markAllSeen(parsed.data, user);
  }

  @Post(':id/marcar-visto')
  @HttpCode(200)
  @ApiOperation({ summary: 'Marca el aviso como visto para el usuario actual (idempotente)' })
  @ApiOkResponse({
    description: 'Aviso con seenAt del usuario actual; repetir conserva la primera lectura',
  })
  markSeen(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    const parsed = z.string().min(1).max(100).safeParse(id);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    return this.notices.markSeen(parsed.data, user);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Consulta un aviso' })
  detail(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    const parsed = z.string().min(1).max(100).safeParse(id);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    return this.notices.detail(parsed.data, user.userId);
  }
}
