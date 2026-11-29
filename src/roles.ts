import { ForbiddenException, SetMetadata } from '@nestjs/common';
const LV: Record<string, number> = { viewer: 1, editor: 2, owner: 3 };
/** Minimum workspace role for a route. Enforced inside AuthGuard against the role looked up on every request, so changes apply immediately. */
export const Role = (min: 'viewer' | 'editor' | 'owner') => SetMetadata('role', min);
export function need(req: any, min: string) {
  if ((LV[req.user?.role] || 0) < LV[min]) throw new ForbiddenException(`This needs the ${min} role (you are ${req.user?.role || 'unknown'}).`);
}
