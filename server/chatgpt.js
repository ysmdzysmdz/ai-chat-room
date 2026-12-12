import {cdpVersion, cdpHint, resolveChatBinding, runConversationTurn} from './chatgpt-cdp.js';

export {resolveChatBinding};

const replyTimeoutMs = () => Math.max(60000, Number(process.env.CHATGPT_REPLY_TIMEOUT_MS) || 600000);

/**
 * ChatGPT 桌面端原会话适配器。会话本体存放在 ChatGPT 账号里（云会话）或
 * 桌面端本地线程库中（Codex 会话），群聊只保存指向它的绑定信息；
 * 本适配器不创建、也不删除任何原生会话。
 */
export const chatgptAgent = {
  id: 'chatgpt',
  name: 'ChatGPT 原会话',
  features: {resume: true, cancel: true},
  sessions: {
    normalize: id => typeof id === 'string' && id.trim() ? id.trim() : null,
    scope: () => 'chatgpt-desktop'
  },
  async diagnose() {
    const command = 'ChatGPT 桌面端 CDP（127.0.0.1:9222）';
    try {
      const version = await cdpVersion();
      return {command, version: version.Browser || version['User-Agent'] || '已连接'};
    } catch (error) {
      return {command, error: error.message};
    }
  },
  async run(member, prompt, options = {}) {
    const chat = member.chatgptChat;
    if (!chat?.id) throw new Error('成员未绑定 ChatGPT 原会话，请移除成员后重新添加');
    const result = await runConversationTurn({
      chatId: chat.id,
      kind: chat.kind || '',
      message: prompt,
      timeoutMs: replyTimeoutMs(),
      signal: options.signal
    });
    return {sessionId: chat.id, sessionCreated: false, answer: result.reply};
  }
};

export const chatgptStartHint = cdpHint;
