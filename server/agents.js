import { codexModels, runCodex } from './codex.js';

const agents = new Map([
  ['codex', { name: 'Codex CLI', run: runCodex, models: codexModels }],
  ['claude', { name: 'Claude' }],
  ['dsh', { name: 'DSH' }]
]);

export function agentCatalog() {
  return Array.from(agents, ([id, agent]) => ({
    id, name: agent.name, available: Boolean(agent.run), models: agent.models?.() ?? []
  }));
}

export function agentRunner(id) {
  const agent = agents.get(id);
  if (!agent?.run) throw new Error((agent?.name || '该 Agent 类型') + ' 尚未接入');
  return agent.run;
}

export function runAgent(member, prompt, options) {
  return agentRunner(member.provider)(member, prompt, options);
}
