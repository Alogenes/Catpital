import { type QuestBoard, questEventVisible } from '@catpital/shared';
import { create } from 'zustand';
import i18n from '../i18n';
import { api } from '../lib/api';
import { sound } from '../lib/sound';
import { useFeed } from './feed';

/** 打开任务页的全局事件（图表上的任务小标签、提示等都可以触发） */
export const OPEN_QUESTS_EVENT = 'catpital:open-quests';
export const openQuests = () => window.dispatchEvent(new Event(OPEN_QUESTS_EVENT));

interface QuestStore {
  board: QuestBoard | null;
  /** 服务器时间 − 本机时间（倒计时用服务器时间，避免本机时钟不准） */
  offsetMs: number;
  loading: boolean;
  load(): Promise<void>;
  /** 成交 / 平仓后稍等片刻再刷新（同一时间的多条推送合并成一次请求） */
  refreshSoon(): void;
}

let timer: ReturnType<typeof setTimeout> | null = null;

export const useQuests = create<QuestStore>()((set, get) => ({
  board: null,
  offsetMs: 0,
  loading: false,
  async load() {
    if (!questEventVisible(new Date(Date.now() + get().offsetMs))) return;
    set({ loading: true });
    try {
      const prev = get().board;
      const board = await api.get<QuestBoard>('/quests');
      set({ board, offsetMs: Date.parse(board.now) - Date.now() });
      // 新完成的任务：弹个提示（首次加载不弹）
      if (prev) {
        const before = new Set(prev.quests.filter((q) => q.done).map((q) => q.id));
        const fresh = board.quests.filter((q) => q.done && !before.has(q.id));
        const feed = useFeed.getState();
        for (const q of fresh) feed.toast('success', i18n.t('quests.toastDone', { title: i18n.t(`quests.items.${q.id}.title`) }));
        if (fresh.length) sound.play('win');
        if (!prev.allDone && board.allDone) feed.toast('success', i18n.t('quests.toastAllDone'));
      }
    } catch {
      /* 活动接口失败不影响交易 */
    } finally {
      set({ loading: false });
    }
  },
  refreshSoon() {
    if (!get().board) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void get().load();
    }, 1500);
  },
}));

/** 本机时间换算成服务器时间 */
export const serverNow = () => Date.now() + useQuests.getState().offsetMs;
