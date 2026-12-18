import { BadRequestException, CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AccessService } from './access.service';
import { UUID_PATTERN } from './values';

/**
 * Runs before every route:
 * 1. Checks the login token (Authorization: Bearer <access token>) and that the session is still active.
 * 2. Checks the store (x-tenant-id header) and that the person works in that store.
 * 3. For @AdminOnly routes, checks the person is an administrator of that store.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly access: AccessService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const flag = (name: string) => this.reflector.getAllAndOverride<boolean>(name, [context.getHandler(), context.getClass()]);
    if (flag('isPublic')) return true;

    const request = context.switchToHttp().getRequest();

    // ---- 1. Who is calling? ----
    const token = (request.headers.authorization ?? '').replace(/^Bearer /, '');
    if (!token) throw new UnauthorizedException('Please log in');
    const user = await this.access.checkToken(token);
    if (!user) throw new UnauthorizedException('Your login has expired or ended, please log in again');
    request.user = { userId: user.userId, sessionId: user.sessionId, isSuperAdmin: user.isSuperAdmin };

    // Super Admin routes: no store, but the person must be a super admin
    if (flag('superAdmin') && !user.isSuperAdmin) throw new ForbiddenException('Only super admins can do this');
    if (flag('noStore')) return true;

    // ---- 2. Which store? ----
    const tenantId = request.headers['x-tenant-id'];
    if (typeof tenantId !== 'string' || !UUID_PATTERN.test(tenantId)) {
      throw new BadRequestException('Send the store id in the x-tenant-id header');
    }
    const store = await this.access.findStore(user, tenantId);
    if (!store) throw new ForbiddenException('You are not a member of this store');
    request.store = store;

    // ---- 3. Admin-only routes ----
    if (flag('adminOnly') && store.role !== 'administrator') {
      throw new ForbiddenException('Only administrators can do this');
    }

    // ---- 4. Custom roles: only what the role allows ----
    const permission = this.reflector.getAllAndOverride<string>('permission', [context.getHandler(), context.getClass()]);
    if (permission && store.permissions && !store.permissions.includes(permission)) {
      throw new ForbiddenException('Your role does not allow this');
    }
    return true;
  }
}
