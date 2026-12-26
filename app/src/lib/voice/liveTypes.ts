import type { Message } from '@/store/types';

export type LivePhase = 'connecting' | 'listening' | 'thinking' | 'speaking' | 'closing' | 'error';

export interface LiveSnapshot {
  active: boolean;
  phase: LivePhase;
  muted: boolean;
  userCaption: string;
  assistantCaption: string;
  lastUserText: string;
  lastAssistantText: string;
  model: string;
  usageSeconds?: number;
  errorMessage?: string;
}

export interface LiveSessionCallbacks {
  onSnapshot: (snapshot: LiveSnapshot) => void;
  onTurn: (userText: string, assistantText: string) => void;
  onError?: (message: string) => void;
  onEnded?: () => void;
}

export interface LiveSession {
  start(): Promise<void>;
  setMuted(muted: boolean): void;
  stop(): Promise<void>;
  isActive(): boolean;
}

export interface VoiceHistoryItem {
  role: 'user' | 'assistant';
  text: string;
}

function cleanHistoryText(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' [代码略] ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function pickVoiceHistoryMessages(
  messages: Message[],
  maxCount = 12,
  maxTotalChars = 2000,
): VoiceHistoryItem[] {
  const filtered: VoiceHistoryItem[] = [];
  for (const message of messages) {
    if ((message.role !== 'user' && message.role !== 'assistant') || message.localOnly) continue;
    const cleaned = cleanHistoryText(message.text ?? '');
    if (!cleaned) continue;
    filtered.push({ role: message.role, text: cleaned.slice(0, 300) });
  }
  const out: VoiceHistoryItem[] = [];
  let total = 0;
  for (let i = filtered.length - 1; i >= 0 && out.length < maxCount; i--) {
    const item = filtered[i];
    if (total + item.text.length > maxTotalChars && out.length > 0) break;
    out.unshift(item);
    total += item.text.length;
  }
  return out;
}

export function buildVoiceInstructions(options: {
  locale: string;
  workspacePath?: string;
}): string {
  const workspace = options.workspacePath?.trim();
  if (options.locale.toLowerCase().startsWith('zh')) {
    return [
      '你是 UltraGameStudio 游戏开发工作台里的实时语音助手。',
      '用自然口语与用户对话（默认简体中文，用户换语言时跟随切换），每次回答控制在 1 到 3 句短句，直奔结论。',
      '不要朗读代码块、大段英文路径或 Markdown 符号；不要声称自己已经修改文件或执行了命令，你当前只做语音讨论。',
      '需要落地改代码时，把结论说清楚，提醒用户可以把结论填入输入框交给编码模型执行。',
      workspace ? `当前工作区目录：${workspace}。` : '',
    ]
      .filter(Boolean)
      .join('');
  }
  return [
    'You are the live voice assistant inside UltraGameStudio.',
    'Speak naturally and concisely: answer in 1 to 3 short sentences, matching the user language.',
    'Never read out code blocks or long file paths, and never claim you edited files or ran commands.',
    'When code changes are needed, state the conclusion clearly so the user can insert it into the composer for the coding model.',
    workspace ? `Current workspace directory: ${workspace}.` : '',
  ]
    .filter(Boolean)
    .join('');
}
