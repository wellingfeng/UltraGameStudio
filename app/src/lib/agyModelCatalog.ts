/**
 * Google 账号（Antigravity CLI，`agy`）模型 id 的家族 / 基础模型 / 档位解析。
 *
 * `agy models` 下发的 id 形如 `claude-opus-5-5-low`、`gemini-4-neon-xhigh`，
 * 即 `基础模型-档位`。同一 Google 账号登录态下 Gemini 与 Claude（及后续开放
 * 的 GPT）模型共用一套协议。Grok 账号（统一版 CLI 2.x）的订阅目录同样是
 * `grok-*` / `claude-*` / `gpt-*` / `gemini-*` 混排，复用同一套家族解析。
 * 本模块只依赖 id 字符串本身做纯解析，供模型分组、档位折叠与思考深度联动
 * 共用；不访问后端，可单测。
 */

/** `agy` 在模型 id 末尾使用的档位后缀，按强度升序。 */
export const AGY_EFFORT_ORDER = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

export type AgyModelFamily = 'grok' | 'gemini' | 'claude' | 'gpt' | 'other';

export interface AgyModelIdParts {
  /** 去掉末尾档位后缀的基础模型 id；无后缀时等于完整 id。 */
  base: string;
  /** 末尾档位后缀；无后缀为 null。 */
  effort: string | null;
}

/** 拆分 `基础模型-档位` id。后缀不在已知档位表里时保留原样。 */
export function splitAgyModelId(id: string): AgyModelIdParts {
  const trimmed = id.trim().toLowerCase();
  for (const level of AGY_EFFORT_ORDER) {
    const suffix = `-${level}`;
    if (trimmed.endsWith(suffix) && trimmed.length > suffix.length) {
      return { base: trimmed.slice(0, -suffix.length), effort: level };
    }
  }
  return { base: trimmed, effort: null };
}

/** 模型 id 所属家族；Grok 订阅与 Google 账号目录共用。 */
export function agyModelFamily(id: string): AgyModelFamily {
  const lower = id.trim().toLowerCase();
  if (lower.startsWith('grok') || lower.startsWith('composer')) return 'grok';
  if (lower.startsWith('gemini')) return 'gemini';
  if (lower.startsWith('claude')) return 'claude';
  if (/^(gpt|codex|o\d)/.test(lower)) return 'gpt';
  return 'other';
}

/** 家族展示顺序：Grok / Claude / GPT / Gemini / 其它（编排器等）。 */
const FAMILY_ORDER: Record<AgyModelFamily, number> = {
  grok: 0,
  claude: 1,
  gpt: 2,
  gemini: 3,
  other: 4,
};

/** 家族分组的展示名（下拉分组头直接用，不做 i18n：与配额组名一致）。 */
export function agyFamilyLabel(family: AgyModelFamily): string {
  switch (family) {
    case 'grok':
      return 'Grok';
    case 'claude':
      return 'Claude';
    case 'gpt':
      return 'GPT';
    case 'gemini':
      return 'Gemini';
    default:
      return 'Orchestrator';
  }
}

/** `gemini-4-neon` → `Gemini 4 Neon`、`claude-opus-5-5` → `Claude Opus 5.5`。 */
export function prettifyAgyModelLabel(id: string): string {
  return id
    .split('-')
    .map((part) => (part.length > 0 ? part[0].toUpperCase() + part.slice(1) : part))
    .join(' ');
}

/**
 * 从候选 id 集合里找出 `model`（可带后缀）基础模型实际存在的档位变体，
 * 按档位强度升序返回。无变体时返回空数组 —— 调用方应视为「该模型不支持
 * 档位选择」，不要虚构档位。
 */
export function agyVariantLevels(
  model: string | undefined,
  candidates: readonly string[],
): string[] {
  const { base } = splitAgyModelId(model ?? '');
  if (!base) return [];
  const levels = new Set<string>();
  for (const candidate of candidates) {
    const parts = splitAgyModelId(candidate);
    if (parts.base === base && parts.effort) levels.add(parts.effort);
  }
  return AGY_EFFORT_ORDER.filter((level) => levels.has(level));
}

/**
 * 目录匹配法：基础模型 + 档位 → 目录里真实存在的精确 id。变体不存在时返回
 * null（调用方应回退为不带后缀的原始 id，而不是虚构一个 id 传给 `agy`）。
 */
export function agyModelWithEffort(
  model: string,
  effort: string | null | undefined,
  candidates: readonly string[],
): string | null {
  const { base } = splitAgyModelId(model);
  const level = effort?.trim().toLowerCase();
  if (!base || !level) return null;
  const wanted = `${base}-${level}`;
  const match = candidates.find(
    (candidate) => candidate.trim().toLowerCase() === wanted,
  );
  return match?.trim() ?? null;
}

/** 同一基础模型的若干档位变体折叠后的一条展示项。 */
export interface AgyModelGroup {
  /** 基础模型 id（也是选择后保存的 id）。 */
  id: string;
  family: AgyModelFamily;
  label: string;
  /** 目录里真实存在的档位变体（强度升序），空数组 = 无变体。 */
  efforts: string[];
  /** 每个档位对应的精确 id（与 efforts 对齐）。 */
  variants: Record<string, string>;
}

/**
 * 分组展示名：优先用目录官方标签（`Claude Opus 5.5 (Medium)` 去掉档位括注），
 * 查不到再回退为 id 美化结果。
 */
export function agyGroupLabel(
  group: AgyModelGroup,
  labels?: Map<string, string>,
): string {
  const direct = labels?.get(group.id);
  if (direct) return direct;
  const variantLabel = group.efforts.length
    ? labels?.get(group.variants[group.efforts[0]])
    : undefined;
  if (variantLabel) {
    const stripped = variantLabel
      .replace(/\s*\((low|medium|high|xhigh|max)\)\s*$/i, '')
      .trim();
    if (stripped) return stripped;
  }
  return group.label;
}

/**
 * Gemini 配额见底时，配额面板向 AIDock 广播「切换到 Claude 模型」的事件名；
 * detail 为建议的基础模型 id。
 */
export const GOOGLE_ACCOUNT_SWITCH_EVENT = 'ugs:google-account-switch-claude';

/** 目录里建议默认使用的 Claude 基础模型：优先 Opus 族；无 Claude 模型返回 null。 */
export function strongestClaudeBaseModel(ids: readonly string[]): string | null {
  const claudeGroups = collapseAgyModelGroups(ids).filter(
    (group) => group.family === 'claude',
  );
  if (claudeGroups.length === 0) return null;
  return (claudeGroups.find((group) => group.id.includes('opus')) ?? claudeGroups[0]).id;
}

/**
 * 把 `agy models` 的平铺 id 列表折叠成分组目录：同一基础模型的不同档位
 * 合并为一条，按家族与模型名排序。
 */
export function collapseAgyModelGroups(ids: readonly string[]): AgyModelGroup[] {
  const groups = new Map<string, AgyModelGroup>();
  for (const raw of ids) {
    const id = raw.trim();
    if (!id) continue;
    const parts = splitAgyModelId(id);
    const existing = groups.get(parts.base);
    if (existing) {
      if (parts.effort) {
        existing.efforts.push(parts.effort);
        existing.variants[parts.effort] = id;
      }
      continue;
    }
    const group: AgyModelGroup = {
      id: parts.base,
      family: agyModelFamily(parts.base),
      label: prettifyAgyModelLabel(parts.base),
      efforts: parts.effort ? [parts.effort] : [],
      variants: parts.effort ? { [parts.effort]: id } : {},
    };
    groups.set(parts.base, group);
  }
  const out = [...groups.values()];
  for (const group of out) {
    group.efforts = AGY_EFFORT_ORDER.filter((level) => group.efforts.includes(level));
  }
  out.sort((a, b) => {
    const familyDiff = FAMILY_ORDER[a.family] - FAMILY_ORDER[b.family];
    if (familyDiff) return familyDiff;
    return a.id.localeCompare(b.id);
  });
  return out;
}
