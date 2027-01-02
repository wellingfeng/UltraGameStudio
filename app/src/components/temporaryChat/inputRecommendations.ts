import { invoke } from '@tauri-apps/api/core';
import { tauriAvailable } from '@/lib/tauri';
import {
  allChatSessionGroups,
  CHAT_SESSIONS_STORAGE_PREFIX,
  type ChatSession,
  type ChatSessions,
} from './sessions';

export type InputHistoryEntry = { text: string; updatedAt: number };
export type InputRecommendationOptions = {
  limit?: number;
  excludeTexts?: readonly string[];
  now?: number;
};

export const INPUT_RECOMMENDATION_LIMIT = 3;
const MIN_CANDIDATE_LENGTH = 2;
const MAX_CANDIDATE_LENGTH = 120;
const NEAR_DUPLICATE_SIMILARITY = 0.6;
const DISK_CACHE_TTL_MS = 30_000;
const MAX_HISTORY_FILES = 2000;
const READ_BATCH_SIZE = 16;
const TEMP_CHAT_DIR = 'temporary-chat';
const DAY_MS = 86_400_000;

const PATH_OR_QUOTED = /`[^`]*`|(?:[a-zA-Z]:[\\/]|\\\\)[^\s`，。；、]+/g;
const RESIDUAL_STRIP = /[^\w\u3400-\u9fff]+/g;
const NORM_STRIP = /[^\w\u3400-\u9fff]+/g;
const NUMBERED_ITEM = /^\d+\s*[.、)]\s*/;
const URL_ONLY = /^https?:\/\/\S+$/i;
const TEMP_ATTACHMENT = /clipboard-images|pasted-\d{10,}|\.ultragamestudio[\\/]temp/i;

export function cleanCandidateText(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (raw.includes('```')) return null;
  const lineBreaks = raw.match(/\n/g)?.length ?? 0;
  if (lineBreaks > 2) return null;
  if (TEMP_ATTACHMENT.test(raw)) return null;
  const text = raw.trim().replace(/\s+/g, ' ');
  if (text.length < MIN_CANDIDATE_LENGTH || text.length > MAX_CANDIDATE_LENGTH) return null;
  if (text.startsWith('/') || NUMBERED_ITEM.test(text) || URL_ONLY.test(text)) return null;
  if (!/[A-Za-z\u3400-\u9fff]/.test(text)) return null;
  const residual = text.replace(PATH_OR_QUOTED, ' ').replace(RESIDUAL_STRIP, '');
  if (residual.length < 2) return null;
  return text;
}

function normalizeKey(text: string): string {
  return text.toLowerCase().replace(NORM_STRIP, '');
}

function bigramsOf(normalized: string): Set<string> {
  if (normalized.length < 2) return new Set(normalized ? [normalized] : []);
  const set = new Set<string>();
  for (let i = 0; i < normalized.length - 1; i++) set.add(normalized.slice(i, i + 2));
  return set;
}

function bigramSimilarity(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let intersection = 0;
  for (const item of a) if (b.has(item)) intersection++;
  return (2 * intersection) / (a.size + b.size);
}

type CandidateGroup = {
  key: string;
  count: number;
  lastAt: number;
  score: number;
  text: string;
  grams: Set<string>;
  variants: Map<string, { count: number; lastAt: number }>;
};

export function selectInputRecommendations(
  entries: readonly InputHistoryEntry[],
  options: InputRecommendationOptions = {},
): string[] {
  const limit = options.limit ?? INPUT_RECOMMENDATION_LIMIT;
  if (limit <= 0 || !entries.length) return [];
  const now = options.now ?? Date.now();
  const excludeKeys = new Set<string>();
  for (const excluded of options.excludeTexts ?? []) {
    const cleaned = cleanCandidateText(excluded);
    const key = normalizeKey(typeof cleaned === 'string' ? cleaned : excluded);
    if (key) excludeKeys.add(key);
  }

  const groups = new Map<string, CandidateGroup>();
  for (const entry of entries) {
    const text = cleanCandidateText(entry?.text);
    if (!text) continue;
    const key = normalizeKey(text);
    if (!key) continue;
    const updatedAt = typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0;
    let group = groups.get(key);
    if (!group) {
      group = { key, count: 0, lastAt: 0, score: 0, text, grams: bigramsOf(key), variants: new Map() };
      groups.set(key, group);
    }
    group.count += 1;
    group.lastAt = Math.max(group.lastAt, updatedAt);
    const variant = group.variants.get(text) ?? { count: 0, lastAt: 0 };
    variant.count += 1;
    variant.lastAt = Math.max(variant.lastAt, updatedAt);
    group.variants.set(text, variant);
  }

  const candidates: CandidateGroup[] = [];
  for (const group of groups.values()) {
    if (excludeKeys.has(group.key)) continue;
    let best: { text: string; count: number; lastAt: number } | undefined;
    for (const [text, stat] of group.variants) {
      if (!best || stat.count > best.count || (stat.count === best.count && stat.lastAt > best.lastAt)) {
        best = { text, ...stat };
      }
    }
    group.text = best?.text ?? group.text;
    const ageDays = Math.max(0, (now - group.lastAt) / DAY_MS);
    const recencyFactor = 1 / (1 + ageDays / 21);
    group.score = Math.log2(1 + group.count) * (0.45 + 0.55 * recencyFactor);
    candidates.push(group);
  }
  candidates.sort((a, b) => b.score - a.score || b.lastAt - a.lastAt || a.key.localeCompare(b.key));

  const picked: CandidateGroup[] = [];
  for (const candidate of candidates) {
    if (picked.some(item => bigramSimilarity(item.grams, candidate.grams) >= NEAR_DUPLICATE_SIMILARITY)) continue;
    picked.push(candidate);
    if (picked.length >= limit) break;
  }
  return picked.map(item => item.text);
}

type SessionLike = { updatedAt?: unknown; turns?: unknown };

function entriesFromSessions(sessions: readonly SessionLike[]): InputHistoryEntry[] {
  const entries: InputHistoryEntry[] = [];
  for (const session of sessions) {
    if (!session || typeof session !== 'object') continue;
    const updatedAt = typeof session.updatedAt === 'number' && Number.isFinite(session.updatedAt) ? session.updatedAt : 0;
    const turns = Array.isArray(session.turns) ? session.turns : [];
    turns.forEach((turn, index) => {
      const user = (turn as { user?: unknown } | null)?.user;
      if (typeof user === 'string' && user.trim()) {
        entries.push({ text: user, updatedAt: updatedAt - (turns.length - 1 - index) * 1000 });
      }
    });
  }
  return entries;
}

export function extractHistoryEntriesFromJson(raw: unknown): InputHistoryEntry[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const data = JSON.parse(raw) as { sessions?: unknown } | null;
    if (!data || !Array.isArray(data.sessions)) return [];
    return entriesFromSessions(data.sessions as SessionLike[]);
  } catch {
    return [];
  }
}

let diskCache: { at: number; entries: InputHistoryEntry[] } | undefined;
let diskInflight: Promise<InputHistoryEntry[]> | undefined;

function loadDiskEntries(): Promise<InputHistoryEntry[]> {
  if (!tauriAvailable()) return Promise.resolve([]);
  if (diskCache && Date.now() - diskCache.at < DISK_CACHE_TTL_MS) return Promise.resolve(diskCache.entries);
  if (diskInflight) return diskInflight;
  diskInflight = (async () => {
    try {
      const listed = await invoke<unknown>('history_list_dir', { relPath: TEMP_CHAT_DIR }).catch(() => []);
      const names = (Array.isArray(listed) ? listed : [])
        .filter((name): name is string => typeof name === 'string' && name.endsWith('.json') && !/[\\/]/.test(name))
        .slice(0, MAX_HISTORY_FILES);
      const batches: InputHistoryEntry[][] = [];
      for (let start = 0; start < names.length; start += READ_BATCH_SIZE) {
        const batch = await Promise.all(names.slice(start, start + READ_BATCH_SIZE).map(async name => {
          try {
            const raw = await invoke<string | null>('history_read_json', { relPath: `${TEMP_CHAT_DIR}/${name}` });
            return extractHistoryEntriesFromJson(raw);
          } catch {
            return [];
          }
        }));
        batches.push(...batch);
      }
      const entries = batches.flat();
      diskCache = { at: Date.now(), entries };
      return entries;
    } finally {
      diskInflight = undefined;
    }
  })();
  return diskInflight;
}

function collectLocalStorageEntries(loadedStorageKeys: ReadonlySet<string>): InputHistoryEntry[] {
  const entries: InputHistoryEntry[] = [];
  try {
    if (typeof localStorage === 'undefined') return entries;
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith(CHAT_SESSIONS_STORAGE_PREFIX) || loadedStorageKeys.has(key)) continue;
      entries.push(...extractHistoryEntriesFromJson(localStorage.getItem(key)));
    }
  } catch { /* Storage unavailable: in-memory groups and disk still cover history. */ }
  return entries;
}

export async function collectTemporaryChatInputEntries(
  extraGroups: readonly ChatSessions[] = [],
): Promise<InputHistoryEntry[]> {
  const disk = await loadDiskEntries();
  const seenGroups = new Set<ChatSessions>();
  const loadedStorageKeys = new Set<string>();
  const memoryEntries: InputHistoryEntry[] = [];
  for (const group of [...allChatSessionGroups(), ...extraGroups]) {
    if (!group || seenGroups.has(group)) continue;
    seenGroups.add(group);
    if (group.key) loadedStorageKeys.add(CHAT_SESSIONS_STORAGE_PREFIX + encodeURIComponent(group.key));
    memoryEntries.push(...entriesFromSessions(group.sessions as ChatSession[]));
  }
  return [...disk, ...collectLocalStorageEntries(loadedStorageKeys), ...memoryEntries];
}

export function resetInputRecommendationCacheForTests(): void {
  diskCache = undefined;
  diskInflight = undefined;
}
