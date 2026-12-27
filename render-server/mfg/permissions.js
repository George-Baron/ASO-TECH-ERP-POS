// Manufacturing permissions. View is wide; editing is production; approving is manager/admin only (and never the maker: the database enforces that).
export const ROLE_PERMS = {
  admin: ['*'],
  manager: ['mfg.view', 'mfg.edit', 'mfg.plan', 'mfg.order', 'mfg.stock', 'mfg.floor', 'mfg.quality', 'mfg.approve', 'mfg.config'],
  production: ['mfg.view', 'mfg.edit', 'mfg.plan', 'mfg.order', 'mfg.stock', 'mfg.floor'],
  quality: ['mfg.view', 'mfg.quality'],
  supervisor: ['mfg.view', 'mfg.stock', 'mfg.floor'],
  warehouse: ['mfg.view'], inventory: ['mfg.view'], purchasing: ['mfg.view'], purchasing_mgr: ['mfg.view'], accounts: ['mfg.view'], auditor: ['mfg.view'],
};
export const can = (role, perm) => { const p = ROLE_PERMS[role]; return !!p && (p.includes('*') || p.includes(perm)); };
