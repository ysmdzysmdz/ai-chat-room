import {observeRoomTurn} from './dsh-host-turn.js';
/** Interface for the Host-side integration, never an HTTP/RPC method accepting an arbitrary session.
 * The caller owns consent, persistent request fencing, and the lifetime of the registered policy. */
export function createHostDispatch(ctx, sessionId, bindingId, cwd) {
  if(typeof sessionId!=='string'||!sessionId||typeof bindingId!=='string'||!bindingId) throw Error('Invalid pairing');
  const kind='ai-chat-room-'+bindingId, role={name:'room/send',resource:'session',actions:['session/prompt']};
  const revoke=ctx.remoteAccess.registerPolicy(kind,{bindings:p=>p.kind===kind&&p.bindingId===bindingId
    ? [{role,resource:{kind:'session',id:sessionId}}] : []});
  const peer=ctx.connection.createPeer({principal:{kind,bindingId},interactions:'none'});
  let locked=false;
  return {async close(){try{await peer.dispose()}finally{revoke()}},async submit(requestId,prompt,{signal=AbortSignal.timeout(180000)}={}){
    if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(requestId)||typeof prompt!=='string'||!prompt.trim()||Buffer.byteLength(prompt)>524288) throw Error('Invalid request');
    if(locked) throw Object.assign(Error('Host session busy'),{code:'HOST_BUSY_BEFORE_ADMISSION'});
    locked=true;let off,guard,abort;
    try {
      signal.throwIfAborted();
      const resolved=await ctx.sessionController.resolveAgent(sessionId);
      const agent=resolved?.agent;
      if(!agent||agent.id!==sessionId) throw Error('Bound Host session unavailable');
      if(agent.session.header.cwd!==cwd) throw Error('Paired Host working directory changed');
      if(agent.status!=='idle'||agent.inbox.nextTurn.length||agent.inbox.nextStep.length) throw Object.assign(Error('Host session busy'),{code:'HOST_BUSY_BEFORE_ADMISSION'});
      const filter=observeRoomTurn(sessionId,requestId,agent.session.seq);
      let settle;const completion=new Promise(r=>{settle=r});
      // No history snapshot, no arbitrary matching of the last assistant line.
      let ownedTurn,conflictTurn;
      guard=ctx.on('agent/pre-step',async(payload,next)=>{
        const decision=await next();
        if(payload.agent!==agent || decision.kind!=='enter')return decision;
        const users=decision.messages.filter(m=>['user','retry'].includes(m.source?.kind));
        const owned=users.find(m=>m.source.rpcId===requestId);
        if(owned)ownedTurn=payload.turn;
        if(ownedTurn!==payload.turn)return decision;
        const foreign=users.filter(m=>m.source.rpcId!==requestId);
        if(!foreign.length)return decision;
        conflictTurn=payload.turn;
        // A direct prompt claimed alongside a not-yet-delivered room prompt wins.
        // For steer arriving later, preserve its original ID/source in the *next*
        // native turn rather than letting both parties' instructions share a step.
        if(owned)return {...decision,messages:decision.messages.filter(m=>m!==owned)};
        for(const message of foreign)agent.followup(message);
        return {...decision,messages:decision.messages.filter(m=>!foreign.includes(m))};
      });
      off=ctx.on('session/event',(s,e)=>{if(s!==agent.session)return;if(e.type==='turn/end' && e.data.turn===conflictTurn){settle({status:'conflict'});return}const out=filter(s,e);if(out)settle(out)});
      abort=()=>settle({status:'unknown'});signal.addEventListener('abort',abort,{once:true});
      signal.throwIfAborted();
      const receipt=await ctx.typertGateway.invoke({namespace:'session',method:'prompt',peer,signal,
        args:{request:{requestId,sessionId,mode:'queue',content:[{type:'text',text:prompt}]}}});
      if(receipt?.accepted!==true)throw Error('Host did not accept request');
      const outcome=await completion;
      if(outcome.status!=='completed')throw Error('Host turn '+outcome.status);
      return outcome.text;
    }finally{if(abort)signal.removeEventListener('abort',abort);try{guard?.();off?.()}finally{locked=false}}
  }};
}
