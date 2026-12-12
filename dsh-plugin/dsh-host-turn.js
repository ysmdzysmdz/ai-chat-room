/** Observe new DSH session/event notifications only; never consult projected history.
 * Return nothing for admission, tool use, thinking or another session.
 * A turn that consumes another person's input is never safe to publish. */
export function observeRoomTurn(sessionId, requestId, fromSeq) {
  if (!sessionId || !requestId || !Number.isSafeInteger(fromSeq) || fromSeq < 0) throw Error('Invalid observation boundary');
  let turn, ours=false, foreign=false, last='', done=false;
  return (session,event) => {
    if (done || session?.id!==sessionId || !Number.isSafeInteger(event?.seq) || event.seq<fromSeq) return;
    const d=event.data;
    if(event.type==='turn/start') {turn=d.turn; ours=false; foreign=false; last='';return;}
    if(turn===undefined) return;
    if(event.type==='user/message' && ['user','retry'].includes(d.source?.kind)) {
      if(d.source.rpcId===requestId) ours=true; else foreign=true;
    }
    if(event.type==='assistant/message' && d.turn===turn && ours && !foreign) {
      const parts=d.message?.content;
      last=Array.isArray(parts) && !parts.some(p=>p.type==='tool-call') ? parts.filter(p=>p.type==='text').map(p=>p.text).join('') : '';
    }
    if(event.type!=='turn/end' || d.turn!==turn) return;
    turn=undefined;
    if(!ours) return;
    done=true;
    if(foreign) return {status:'conflict'};
    if(d.reason?.kind!=='completed' || (!last.trim() || Buffer.byteLength(last)>524288)) return {status:'failed'};
    return {status:'completed',text:last};
  };
}