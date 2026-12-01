import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  NotFoundException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { z } from 'zod';
import {
  clientInputSchema,
  clientListQuerySchema,
  siteInputSchema,
  siteListQuerySchema,
  supervisorAssignmentSchema,
} from '@garita/shared';
import { CurrentUser, Roles } from '../auth/auth.decorators';
import type { AuthenticatedUser } from '../auth/auth.types';
import { SitesService } from './sites.service';

function parse<T>(
  schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } },
  value: unknown,
): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new BadRequestException('Los datos enviados no son válidos');
  return result.data;
}

const deactivationSchema = z.object({ confirm: z.boolean().optional().default(false) });

@ApiTags('Predios y clientes')
@ApiBearerAuth()
@Controller()
export class SitesController {
  constructor(private readonly sites: SitesService) {}

  @Get('clientes')
  @Roles('admin', 'supervisor')
  clients(@Query() query: unknown, @CurrentUser() user: AuthenticatedUser) {
    const parsed = parse(clientListQuerySchema, query);
    return this.sites.listClients(parsed, user);
  }
  @Post('clientes')
  @Roles('admin')
  createClient(@Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    return this.sites.createClient(parse(clientInputSchema, body), user.userId, user.companyId);
  }
  @Patch('clientes/:id')
  @Roles('admin')
  updateClient(
    @Param('id') id: string,
    @Body() body: unknown,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.sites.updateClient(id, parse(clientInputSchema, body), user.userId);
  }
  @Post('clientes/:id/reactivar')
  @Roles('admin')
  @ApiOperation({ summary: 'Reactiva un cliente, sus predios y el acceso de su contacto' })
  @ApiConflictResponse({ description: 'El cliente ya está activo' })
  reactivateClient(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.sites.reactivateClient(id, user.userId);
  }
  @Post('clientes/:id/baja')
  @Roles('admin')
  @ApiOperation({ summary: 'Da de baja un cliente y cancela sus turnos' })
  @ApiBody({
    schema: { type: 'object', properties: { confirm: { type: 'boolean', default: false } } },
  })
  @ApiConflictResponse({ description: 'Requiere confirmación; incluye el resumen del impacto' })
  deactivateClient(
    @Param('id') id: string,
    @Body() raw: unknown,
    @CurrentUser() admin: AuthenticatedUser,
  ) {
    return this.sites.deactivateClient(
      id,
      parse(deactivationSchema, raw ?? {}).confirm,
      admin.userId,
    );
  }
  @Get('clientes/:id/impacto-baja')
  @Roles('admin')
  @ApiOperation({ summary: 'Muestra los turnos y programaciones afectados por la baja' })
  impactClientDeactivation(@Param('id') id: string) {
    return this.sites.impactClientDeactivation(id);
  }
  @Get('clientes/:id')
  @Roles('admin', 'supervisor')
  getClient(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.sites.getClient(id, user);
  }

  @Get('mis-predios')
  @Roles('guard')
  @ApiOperation({ summary: 'Predios del vigilador: por venir o con turnos en los últimos 90 días' })
  listForGuard(@CurrentUser() user: AuthenticatedUser) {
    return this.sites.listForGuard(user);
  }

  @Get('predios')
  @Roles('admin', 'supervisor', 'client')
  listSites(@Query() query: unknown, @CurrentUser() user: AuthenticatedUser) {
    const parsed = parse(siteListQuerySchema, query);
    return this.sites.listSites(parsed.cliente, parsed.estado, user);
  }
  @Get('predios/supervisores-disponibles')
  @Roles('admin')
  availableSupervisors() {
    return this.sites.availableSupervisors();
  }
  @Get('predios/:id')
  @Roles('admin', 'supervisor')
  getSite(@Param('id') id: string) {
    return this.sites.getSite(id);
  }
  @Post('predios')
  @Roles('admin')
  createSite(@Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    const data = parse(siteInputSchema, body);
    return this.sites.createSite({ ...data, companyId: user.companyId });
  }
  @Patch('predios/:id')
  @Roles('admin')
  updateSite(@Param('id') id: string, @Body() body: unknown) {
    return this.sites.updateSite(id, parse(siteInputSchema, body));
  }
  @Post('predios/:id/baja')
  @Roles('admin')
  @ApiOperation({ summary: 'Da de baja un predio y cancela sus turnos' })
  @ApiBody({
    schema: { type: 'object', properties: { confirm: { type: 'boolean', default: false } } },
  })
  @ApiConflictResponse({ description: 'Requiere confirmación; incluye el resumen del impacto' })
  deactivateSite(
    @Param('id') id: string,
    @Body() raw: unknown,
    @CurrentUser() admin: AuthenticatedUser,
  ) {
    return this.sites.deactivateSite(
      id,
      parse(deactivationSchema, raw ?? {}).confirm,
      admin.userId,
    );
  }
  @Get('predios/:id/impacto-baja')
  @Roles('admin')
  @ApiOperation({ summary: 'Muestra los turnos y programaciones afectados por la baja' })
  impactSiteDeactivation(@Param('id') id: string) {
    return this.sites.impactSiteDeactivation(id);
  }
  @Get('predios/:id/supervisores')
  @Roles('admin')
  supervisors(@Param('id') id: string) {
    return this.sites.getSupervisors(id);
  }
  @Put('predios/:id/supervisores')
  @Roles('admin')
  replaceSupervisors(@Param('id') id: string, @Body() body: unknown) {
    return this.sites.replaceSupervisors(id, parse(supervisorAssignmentSchema, body).supervisorIds);
  }
  @Get('usuarios/:id/predios')
  @Roles('admin', 'supervisor')
  async userSites(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    if (user.role === 'supervisor' && user.userId !== id)
      throw new NotFoundException('Recurso no encontrado');
    return this.sites.sitesForSupervisor(id);
  }
}
