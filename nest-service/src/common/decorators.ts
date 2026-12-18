import { applyDecorators, createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';

// ---------- Route rules (read by AuthGuard) ----------

/** Anyone can call this route, no login needed (e.g. /health, /auth/login). */
export const Public = () => SetMetadata('isPublic', true);

/** Logged in, but no store needed (e.g. /auth/me lists the stores). */
export const NoStore = () => SetMetadata('noStore', true);

/** Only store administrators. */
export const AdminOnly = () => SetMetadata('adminOnly', true);

/**
 * Agents with a custom role (Settings → Custom roles) need this permission, e.g. @NeedsPermission('contact_manage').
 * Administrators and agents without a custom role are not limited.
 */
export const NeedsPermission = (permission: string) => SetMetadata('permission', permission);

/** Only for super admins (users.is_super_admin). Works across all stores, so no x-tenant-id. */
export const SuperAdminOnly = () => applyDecorators(SetMetadata('noStore', true), SetMetadata('superAdmin', true));

// ---------- What the guard found out about the caller ----------

export interface LoggedInUser {
  userId: string;
  sessionId: string;
  isSuperAdmin: boolean;
}

export interface StoreContext {
  tenantId: string; // the store (sent in the x-tenant-id header)
  memberId: string; // this person as an agent of that store
  role: 'administrator' | 'agent';
  name: string; // agent's name, for history lines like "Assigned by Alex Mercer"
  permissions: string[] | null; // custom role's permissions; null = no custom role (the plain role's rules)
}

/** @CurrentUser() user: LoggedInUser */
export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest().user);

/** @Store() store: StoreContext */
export const Store = createParamDecorator((_: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest().store);
