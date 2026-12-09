export const defaultSandbox = 'workspace-write';
export const sandboxModes = {
  'read-only':'只读',
  'workspace-write':'工作区可写',
  'danger-full-access':'完全访问'
};
export function sandboxMode(value = defaultSandbox) {
  if (typeof value !== 'string' || !Object.hasOwn(sandboxModes, value)) throw new Error('无效的成员权限');
  return value;
}
