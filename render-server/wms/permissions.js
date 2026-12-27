// Server-side permission map. Must equal the app's ROLES for these keys (tests/wms compares them with index.html).
export const WMS_PERMS = ['stock.move', 'stock.adjust', 'po.receive', 'do.pick', 'putaway.edit', 'xfer', 'settings.edit', 'po.create', 'do.load', 'do.deliver'];
export const ROLE_PERMS = {
  admin: ['*'],
  manager: ['stock.move', 'stock.adjust', 'po.receive', 'do.pick', 'putaway.edit', 'xfer', 'po.create', 'do.load', 'do.deliver'],
  warehouse: ['stock.move', 'stock.adjust', 'po.receive', 'do.pick', 'putaway.edit', 'xfer', 'do.load', 'do.deliver'],
  purchasing: ['po.create'], sales: [], accounts: [],
};
export const READ_ROLES = ['admin', 'manager', 'warehouse', 'purchasing', 'sales', 'accounts'];
export const can = (role, perm) => { const p = ROLE_PERMS[role]; return !!p && (p.includes('*') || p.includes(perm)); };
export const canRead = (role) => READ_ROLES.includes(role);
