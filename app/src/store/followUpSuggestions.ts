import { completeGatewayText } from '@/lib/modelGateway/modelGateway';
import type { ResolvedGatewayRoute } from '@/lib/modelGateway/types';
import type { Locale } from '@/lib/i18n';
import type { FollowUpSuggestions } from './types';

const MAX_USER_CHARS = 1800;
const MAX_ASSISTANT_CHARS = 3200;
const MAX_SUGGESTION_ITEMS = 3;
const MAX_SUGGESTION_ITEM_CHARS = 80;
const MAX_LEAD_CHARS = 48;
const FOLLOW_UP_TIMEOUT_SECONDS = 60;

function clipText(text: string, maxChars: number): string {
  const chars = Array.from(text.trim());
  if (chars.length <= maxChars) return chars.join('');
  return `${chars.slice(0, maxChars).join('')}\n...`;
}

function cleanMessageForPrompt(text: string): string {
  return text
    .replace(/^⏱ [^\n]*(?:\n|$)/, '')
    .replace(/^⚙ (?:路由|模型)：[^\n]*(?:\n|$)/, '')
    .replace(/<<UGS_TOOL>>[\s\S]*?<<UGS_TOOL_END>>/g, '')
    .trim();
}

function normalizeLine(raw: string, maxChars: number): string {
  const cleaned = raw
    .replace(/\r?\n+/g, ' ')
    .replace(/^\s*(?:[-*•]\s*|\d+[.)、]\s*)/, '')
    .replace(/^["'“”‘’`]+|["'“”‘’`]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  const chars = Array.from(cleaned);
  return chars.length > maxChars ? chars.slice(0, maxChars).join('').trim() : cleaned;
}

function extractJsonCandidate(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenced?.[1]) return fenced[1].trim();
  const objStart = trimmed.indexOf('{');
  const objEnd = trimmed.lastIndexOf('}');
  if (objStart >= 0 && objEnd > objStart) {
    return trimmed.slice(objStart, objEnd + 1);
  }
  const arrStart = trimmed.indexOf('[');
  const arrEnd = trimmed.lastIndexOf(']');
  if (arrStart >= 0 && arrEnd > arrStart) {
    return trimmed.slice(arrStart, arrEnd + 1);
  }
  return trimmed;
}

/**
 * Tolerantly parse the model's JSON reply into a clean {@link FollowUpSuggestions}
 * payload. Returns null when no usable items are present.
 */
export function parseFollowUpSuggestions(raw: string): FollowUpSuggestions | null {
  const candidate = extractJsonCandidate(raw);
  if (!candidate) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    return null;
  }

  let rawLead: unknown;
  let rawItems: unknown;
  if (Array.isArray(parsed)) {
    rawItems = parsed;
  } else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    rawLead = obj.lead ?? obj.title ?? obj.intro;
    rawItems = obj.items ?? obj.suggestions ?? obj.followUps;
  } else {
    return null;
  }

  if (!Array.isArray(rawItems)) return null;

  const seen = new Set<string>();
  const items: string[] = [];
  for (const entry of rawItems) {
    if (typeof entry !== 'string') continue;
    const item = normalizeLine(entry, MAX_SUGGESTION_ITEM_CHARS);
    if (!item || item.length < 3) continue;
    const dedupeKey = item.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    items.push(item);
    if (items.length >= MAX_SUGGESTION_ITEMS) break;
  }

  if (items.length === 0) return null;

  const lead =
    typeof rawLead === 'string' ? normalizeLine(rawLead, MAX_LEAD_CHARS) : '';

  return lead ? { lead, items } : { items };
}

function followUpSystemPrompt(locale: Locale): string {
  const isEn = locale === 'en-US';
  if (isEn) {
    return [
      'You generate 2-3 clickable next-step follow-up prompts for a completed chat turn.',
      'Return ONLY a single valid JSON object: {"lead":"short lead-in line","items":["prompt 1","prompt 2","prompt 3"]}.',
      'Rules:',
      '- Every item must be written from the user perspective as a direct, concrete, sendable instruction (start with a verb or specific topic; never say "You can ask me to...").',
      '- Tie suggestions closely to the specific code, architecture, documents, or conclusions discussed in this turn; avoid generic filler like "Tell me more" or "Summarize".',
      '- Keep each item concise (6-18 words). Keep "lead" short (under 12 words), e.g. "If you want to dive deeper, we can:".',
      '- If the turn is pure small talk, an error notice, or has no meaningful next step, return {"items":[]}.',
      '- Output raw JSON only, no markdown fences or explanation.',
    ].join('\n');
  }
  return [
    '你负责在普通对话的一轮回复结束后，为用户生成 2~3 条可直接点击发送的下一步建议。',
    '只输出单个合法 JSON 对象：{"lead":"简短引导语","items":["建议1","建议2","建议3"]}。',
    '规则：',
    '- 每条建议必须站在用户视角、作为可直接发送给 AI 的具体指令（直接以动词或具体任务开头，例如“设计……规则”“细化……逻辑”“补充……测试清单”，不要写“你可以让我……”或“要不要我……”）。',
    '- 紧密结合本轮对话中实际讨论的技术方案、代码模块、数据或结论，给出有推进价值的下一步；禁止输出空泛套话（如“了解更多”“总结一下”“继续”）。',
    '- 每条建议简洁凝练，中文控制在 8~28 字以内，最多 3 条；互相独立不重复。',
    '- lead 是一句自然贴合语境的短引导语（如“如果你想把其中一项落到具体实现上，我们可以继续：”），不超过 30 字。',
    '- 若本轮仅为简单寒暄、纯报错或完全没有延续价值，返回 {"items":[]}。',
    '- 语言跟随本轮对话（中文对话一律用简体中文）。只输出纯 JSON，不要代码块标记或任何额外说明。',
  ].join('\n');
}

function followUpUserPrompt(args: {
  userText: string;
  assistantText: string;
}): string {
  const user = clipText(cleanMessageForPrompt(args.userText), MAX_USER_CHARS);
  const assistant = clipText(
    cleanMessageForPrompt(args.assistantText),
    MAX_ASSISTANT_CHARS,
  );
  return [
    '本轮用户消息：',
    user,
    '',
    '本轮助手回复：',
    assistant,
    '',
    '请生成下一步建议 JSON：',
  ].join('\n');
}

export async function generateFollowUpSuggestions(args: {
  route: ResolvedGatewayRoute;
  userText: string;
  assistantText: string;
  locale: Locale;
  cwd?: string;
}): Promise<FollowUpSuggestions | null> {
  const assistantClean = cleanMessageForPrompt(args.assistantText);
  if (assistantClean.length < 24) return null;

  const raw = await completeGatewayText({
    route: args.route,
    system: followUpSystemPrompt(args.locale),
    userContent: followUpUserPrompt({
      userText: args.userText,
      assistantText: assistantClean,
    }),
    maxTokens: 256,
    permission: 'read-only',
    cwd: args.cwd,
    timeoutSeconds: FOLLOW_UP_TIMEOUT_SECONDS,
  });

  return parseFollowUpSuggestions(raw);
}
