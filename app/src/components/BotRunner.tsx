import { useEffect, useRef, useSyncExternalStore } from 'react';
import { getBotsSnapshot, subscribeBots } from '@/lib/bots/store';
import { botScheduleOccurrence } from '@/lib/bots/automations';
import { runBotAutomation } from '@/lib/bots/runner';

const pending = new Set<string>();

/**
 * Local scheduler for UGS Bots. Runs enabled schedule automations even when the
 * Bots panel is not open, reusing the regular session/model runtime.
 */
export default function BotRunner() {
  const snapshot = useSyncExternalStore(subscribeBots, getBotsSnapshot);
  const lastCheck = useRef(Date.now() - 60_000);

  useEffect(() => {
    if (!snapshot.enabled) return;
    const check = () => {
      const now = new Date();
      const since = lastCheck.current;
      lastCheck.current = now.getTime();
      const current = getBotsSnapshot();
      if (!current.enabled) return;
      for (const bot of current.bots) {
        if (!bot.enabled) continue;
        for (const automation of bot.automations) {
          let occurrence: number | null;
          try {
            occurrence = botScheduleOccurrence(automation, now, since);
          } catch (error) {
            console.error('[bots] 无效的定时表达式', bot.id, automation.id, error);
            continue;
          }
          if (occurrence === null) continue;
          const key = `${bot.id}/${automation.id}/${occurrence}`;
          if (pending.has(key)) continue;
          pending.add(key);
          void runBotAutomation(bot.id, automation.id)
            .catch((error) => console.error('[bots] 定时自动化运行失败', bot.id, automation.id, error))
            .finally(() => pending.delete(key));
        }
      }
    };
    check();
    const timer = window.setInterval(check, 15_000);
    return () => window.clearInterval(timer);
  }, [snapshot.enabled]);

  return null;
}
