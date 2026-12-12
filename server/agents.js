import {defineAgent,agentCapabilities,AgentError} from './base-agent.js';
import {codexAgent} from './codex.js';
import {dshHostAgent} from './dsh-host-client.js';
import {dshAgent} from './dsh.js';
import {chatgptAgent} from './chatgpt.js';

export const defaultAgentId = 'codex';

/** @param {import('./base-agent.js').BaseAgent[]} adapters
 *  @param {Array<{id:string,name:string}>} [planned] */
export function createAgentRegistry(adapters, planned = []) {
  const registered = new Map();
  for (const entry of [...adapters.map(defineAgent), ...planned]) {
    if (registered.has(entry.id)) throw new Error('重复注册 Agent：' + entry.id);
    registered.set(entry.id, entry);
  }
  function get(id) {
    const agent = registered.get(id);
    if (!agent?.run) throw new AgentError('PROVIDER_UNAVAILABLE',(agent?.name || '该 Agent 类型') + ' 尚未接入');
    return agent;
  }
  return {
    get,
    capabilities: id => agentCapabilities(registered.get(id)),
    catalog: () => Array.from(registered.values(), agent => ({
      id:agent.id, name:agent.name, available:Boolean(agent.run), capabilities:agentCapabilities(agent),
      models:agent.cachedModels?.() ?? [], liveModels:Boolean(agent.listModels)
    })),
    async getContext(member,since=0) {
      const adapter=registered.get(member.provider);
      if(!adapter?.context) return null;
      const sessions=adapter.sessions;
      if (!adapter.context || !sessions?.scope || !member.sessionId || !member.sessionScope ||
          sessions.scope(member)!==member.sessionScope) return null;
      const id=sessions.normalize(member.sessionId);
      if (!id) return null;
      try {return await adapter.context(id,since,member) ?? null;} catch {return null;}
    },
    async listModels(id) {
      const agent = get(id);
      return agent.listModels ? agent.listModels() : agent.cachedModels?.() ?? [];
    },
    async run(member, prompt, options) {
      const agent = get(member.provider);
      const started = Date.now();
      const result = await agent.run(member, prompt, options);
      // Stateless providers need not fabricate a reusable native session ID.
      const reply=result && result.sessionId == null && !agentCapabilities(agent).resume
        ? {...result,sessionId:null,sessionCreated:false} : result;
      if (!reply || (reply.sessionId!==null && (typeof reply.sessionId!=='string' || !reply.sessionId.trim())) ||
          (agentCapabilities(agent).resume && reply.sessionId===null) || typeof reply.answer !== 'string')
        throw new AgentError('INVALID_REPLY',agent.name + ' 的运行器未返回有效的 sessionId 和 answer');
      if (!agent.context || !reply.sessionId || reply.context != null) return reply;
      try { return {...reply,context:await agent.context(reply.sessionId,started,member)}; }
      catch { return {...reply,context:null}; }
    }
  };
}

export const agentRegistry = createAgentRegistry([codexAgent,dshAgent,dshHostAgent,chatgptAgent], [
  {id:'claude',name:'Claude'}
]);
export const agentCatalog = agentRegistry.catalog;
export const runAgent = agentRegistry.run;
