/**
 * The contract between a chat member and a CLI adapter. An adapter is shared;
 * the member's session and read cursor are not.
 * @typedef {{ id:string, provider:string, cwd:string, sessionId:string|null,
 *   secondWorkspace?:string, permission?:string, model?:string, effort?:string, imageInput?:ImageInput }} AgentMember
 * @typedef {{ model:string,enabled:boolean|null }} ImageInput
 * @typedef {Record<string,"auto"|"text"|"image">} ModelInputs
 * @typedef {{ id:string, name?:string, efforts?:string[], contextCapacity?:number }} AgentModel
 * @typedef {{ signal?:AbortSignal, correction?:boolean, onPreview?:(text:string)=>void, images?:Array<{type:string, bytes:Buffer}>, withoutImages?:()=>string }} AgentOptions
 * @typedef {{ sessionId:string|null, answer:string, sessionCreated?:boolean, imageInput?:ImageInput, usage?:{input?:number,cachedInput?:number,output?:number}, context?:{used:number, capacity:number}|null }} AgentReply
 * @typedef {{ command?:string|null, version?:string, error?:string, shell?:string|null }} AgentDiagnosis
 * @typedef {{ instructions:(platform:string)=>string, accepts:(shell:string, version:unknown, platform:string)=>boolean }} AgentShellProbe
 * @typedef {{ normalize:(id:unknown)=>string|null, remove?:(id:string)=>Promise<void>, scope?:(member?:AgentMember)=>string, legacyFreshOwnership?:boolean }} AgentSessions
 * @typedef {{
 *   id:string,
 *   name:string,
 *   run:(member:AgentMember, prompt:string, options?:AgentOptions)=>Promise<AgentReply>,
 *   providerSettings?:()=>{baseURL:string,models:string[],modelInputs?:ModelInputs,hasKey:boolean,retry:string},
 *   discoverModels?:(options:object)=>Promise<string[]>,
 *   registerModelProvider?:(config:{mode?:"preset"|"custom",id?:string,baseURL?:string,api?:string,apiKeyEnv?:string,apiKey?:string,displayName?:string,retry?:string,models:string[],modelInputs?:ModelInputs})=>Promise<{verified:boolean,models:AgentModel[]}>,
 *   listModels?:()=>Promise<AgentModel[]>,
 *   cachedModels?:()=>AgentModel[],
 *   diagnose?:(member:AgentMember)=>Promise<AgentDiagnosis>,
 *   features?:{cancel?:boolean,resume?:boolean,images?:boolean,models?:boolean,efforts?:boolean,permissions?:boolean},
 *   context?:(id:string,since:number,member?:AgentMember)=>Promise<{used:number,capacity:number}|null>,
 *   shellProbe?:AgentShellProbe,
 *   sessions?:AgentSessions
 * }} BaseAgent
 */

/** @param {BaseAgent} adapter @returns {BaseAgent} */
export function defineAgent(adapter) {
  if (!adapter?.id || !adapter?.name || !/^[a-z0-9-]+$/.test(adapter.id) || typeof adapter.run !== 'function')
    throw new TypeError('Agent 适配器必须提供 id、name 和 run');
  for (const key of ['listModels', 'cachedModels', 'registerModelProvider', 'providerSettings', 'discoverModels', 'diagnose', 'context']) {
    if (adapter[key] !== undefined && typeof adapter[key] !== 'function')
      throw new TypeError('Agent 适配器方法无效：' + key);
  }
  if (adapter.shellProbe && (typeof adapter.shellProbe.instructions !== 'function' || typeof adapter.shellProbe.accepts !== 'function'))
    throw new TypeError('Agent 适配器必须同时提供 Shell 探测与验证');
  if (adapter.sessions && (typeof adapter.sessions.normalize !== 'function' || (adapter.sessions.remove !== undefined && typeof adapter.sessions.remove !== 'function') || (adapter.sessions.scope !== undefined && typeof adapter.sessions.scope !== 'function')))
    throw new TypeError('Agent 适配器会话方法无效');
  return adapter;
}

export class AgentError extends Error {
  constructor(code,message) { super(message); this.name = 'AgentError'; this.code = code; }
}
// These describe the adapter, not whether the CLI is installed, signed in, or healthy.
export function agentCapabilities(adapter) {
  const f = adapter?.features ?? {};
  return {
    resume:f.resume === true, images:f.images === true,
    models:f.models === true || Boolean(adapter?.listModels || adapter?.cachedModels),
    registerModelProvider:Boolean(adapter?.registerModelProvider),
    efforts:f.efforts === true, permissions:f.permissions === true,
    removeSession:Boolean(adapter?.sessions?.remove), context:Boolean(adapter?.context),
    diagnose:Boolean(adapter?.diagnose), shellProbe:Boolean(adapter?.shellProbe),
    cancel:f.cancel === true, steer:false, stream:false
  };
}
