import { D } from '@catpital/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer } from '../src/http/server.js';
import { type Harness, TEST_MARKET, createHarness } from './support/harness.js';

/** 圣诞任务：进度按活动窗口内的真实成交计算，接口只读 */
let h: Harness;
let app: Awaited<ReturnType<typeof buildServer>>;
let token: string;
const P = '/api/v1';
const A = '400000000000000001';

beforeAll(async () => {
  // 两个有任务的市场（MEOW：连续盈利平仓 3 次；FIH：杠杆 ≤ 5x 时单笔亏掉 50% 本金）
  h = await createHarness([
    { ...TEST_MARKET, code: 'MEOW' },
    { ...TEST_MARKET, code: 'FIH', sortOrder: 2 },
  ]);
  app = await buildServer(h.core, {
    API_BASE_PATH: '/api',
    WS_PATH: '/ws',
    JWT_SECRET: 'test-secret-123',
    DISCORD_CLIENT_ID: '',
    DISCORD_CLIENT_SECRET: '',
    DEV_LOGIN: '1',
    NODE_ENV: 'test',
    DANMAKU_COOLDOWN_MS: 1000,
  });
  await app.ready();
  const res = await app.inject({ method: 'POST', url: `${P}/auth/dev`, payload: { userId: A, username: 'quester' } });
  token = res.json().token;
});
afterAll(async () => {
  await app.close();
  await h.close();
});

const auth = () => ({ authorization: `Bearer ${token}` });
const board = async () => (await app.inject({ method: 'GET', url: `${P}/quests`, headers: auth() })).json();

async function roundTrip(code: string, side: 'BUY' | 'SELL', entry: string, exit: string, leverage = 5) {
  await h.tick(entry, code);
  await h.core.orders.placeOrder(A, { market: code, side, type: 'MARKET', quantity: D(1), leverage: D(leverage) });
  await h.tick(exit, code);
  await h.core.orders.closePosition(A, code);
}

describe('quests', () => {
  it('requires auth', async () => {
    expect((await app.inject({ method: 'GET', url: `${P}/quests` })).statusCode).toBe(401);
  });

  it('only lists quests for markets that exist, and ignores trades before the event', async () => {
    h.setNow(new Date('2026-12-19T12:00:00Z')); // 活动开始前
    await roundTrip('MEOW', 'BUY', '100', '110');
    const b = await board();
    expect(b.phase).toBe('upcoming');
    expect(b.quests.map((q: { market: string }) => q.market)).toEqual(['MEOW', 'FIH']);
    expect(b.quests[0]).toMatchObject({ id: 'meow-streak', current: '0', done: false });
    expect(b.gift).toBe('locked-time');
  });

  it('counts fills inside the event window and reports completion', async () => {
    h.setNow(new Date('2026-12-22T10:00:00Z'));
    await roundTrip('MEOW', 'BUY', '100', '105');
    await roundTrip('MEOW', 'BUY', '100', '95'); // 亏了一笔：连胜清零
    let b = await board();
    expect(b.phase).toBe('active');
    expect(b.quests[0]).toMatchObject({ id: 'meow-streak', current: '1', target: '3', done: false });

    await roundTrip('MEOW', 'SELL', '100', '90'); // 做空赚钱：也是盈利平仓
    await roundTrip('MEOW', 'BUY', '90', '99');
    // 亏损任务：10x 亏 70% 不算（超过 5x 上限）
    await roundTrip('FIH', 'BUY', '100', '93', 10);
    b = await board();
    expect(b.quests[0]).toMatchObject({ current: '2', done: false });
    expect(b.quests[1]).toMatchObject({ id: 'fih-loss', current: '0', done: false });

    await roundTrip('FIH', 'SELL', '100', '112'); // 5x 做空，逆向 12% → 亏约 60% 本金
    await roundTrip('MEOW', 'BUY', '99', '104'); // 第三连胜
    b = await board();
    expect(b.quests[0]).toMatchObject({ current: '3', done: true });
    expect(b.quests[1].done).toBe(true);
    expect(Number(b.quests[1].current)).toBeGreaterThan(0.6);
    expect(b.completed).toBe(2);
    expect(b.allDone).toBe(true);
    // 任务做完了，但礼包要等到新年才能开
    expect(b.gift).toBe('locked-time');
    const open = await app.inject({ method: 'POST', url: `${P}/quests/gift/open`, headers: auth() });
    expect(open.json()).toEqual({ gift: 'locked-time', opened: false });
  });

  it('after the deadline: completion sticks, new trades no longer count, gift is a placeholder', async () => {
    h.setNow(new Date('2027-01-02T10:00:00Z'));
    await roundTrip('MEOW', 'BUY', '100', '120');
    const b = await board();
    expect(b.phase).toBe('ended');
    expect(b.quests[0].current).toBe('3');
    expect(b.gift).toBe('preparing');
  });
});
