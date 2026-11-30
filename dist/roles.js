"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.Role = void 0;
exports.need = need;
const common_1 = require("@nestjs/common");
const LV = { viewer: 1, editor: 2, owner: 3 };
/** Minimum workspace role for a route. Enforced inside AuthGuard against the role looked up on every request, so changes apply immediately. */
const Role = (min) => (0, common_1.SetMetadata)('role', min);
exports.Role = Role;
function need(req, min) {
    if ((LV[req.user?.role] || 0) < LV[min])
        throw new common_1.ForbiddenException(`This needs the ${min} role (you are ${req.user?.role || 'unknown'}).`);
}
