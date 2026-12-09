export const defaultSandbox = 'workspace-write';
export const sandboxModes = {
  'read-only':'只读',
  'workspace-write':'工作区可写',
  'danger-full-access':'完全访问'
};
export function unrestrictedPermissionLabel(permission) {
  return permission === 'danger-full-access' ? '已授权不受限运行（运行器自身策略仍生效）' : '未记录不受限运行授权';
}
export function sandboxMode(value = defaultSandbox) {
  if (typeof value !== 'string' || !Object.hasOwn(sandboxModes, value)) throw new Error('无效的成员权限');
  return value;
}
