import type { FastifyPluginAsync } from 'fastify';
import type { Core } from '../../app.js';

/** 限时活动：圣诞任务与新年礼包（只读） */
export const questRoutes =
  (core: Core): FastifyPluginAsync =>
  async (app) => {
    app.addHook('onRequest', app.authenticate);

    app.get('/', async (req) => core.quests.board(req.user.sub));

    /** 打开礼包：目前礼包还是占位，只返回当前状态（时间未到 / 任务未完成 / 准备中），不发放任何东西 */
    app.post('/gift/open', async (req) => {
      const board = await core.quests.board(req.user.sub);
      return { gift: board.gift, opened: false };
    });
  };
