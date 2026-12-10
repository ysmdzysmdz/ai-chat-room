// Loaded by DSH only for a chat-room turn that requests live previews.
export const name = 'chat-room-live-preview';

export function apply(ctx) {
  ctx.on('agent/assistant-stream', ({agent, frame}) => {
    const start = frame.type === 'start';
    if (!start && !(frame.type === 'chunk' && frame.chunk.type === 'text-delta')) return;
    const params = {sessionId:agent.session.id, start, text:start ? '' : frame.chunk.text};
    process.stdout.write(JSON.stringify({jsonrpc:'2.0',method:'chat-room/preview',params})+'\n');
  }, {global:true});
}
