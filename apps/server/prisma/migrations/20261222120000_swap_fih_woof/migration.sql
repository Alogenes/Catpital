-- FIH ⇄ WOOF 互换代码与名称（图标按代码映射，随之互换）：
--   原 WOOF 行（CRYPTO，价格 / 引擎参数 / K 线 / 持仓 / 事件都按 id 保留）→ 改叫 FIH「小鱼干集团」
--   原 FIH 行（STOCK）→ 改叫 WOOF「汪汪币」，启动时由 RETIRED_MARKETS 平仓下架
-- 幂等：只在 FIH 仍是 STOCK、WOOF 仍是 CRYPTO（尚未互换）时执行；空库直接跳过
DO $$
DECLARE
  fih_id TEXT;
  woof_id TEXT;
BEGIN
  SELECT "id" INTO fih_id FROM "markets" WHERE "code" = 'FIH' AND "kind" = 'STOCK';
  SELECT "id" INTO woof_id FROM "markets" WHERE "code" = 'WOOF' AND "kind" = 'CRYPTO';
  IF fih_id IS NULL OR woof_id IS NULL THEN
    RETURN;
  END IF;

  -- 名称互换（UPDATE ... FROM 读取的是更新前的快照）
  UPDATE "markets" AS m
  SET "name" = o."name", "nameI18n" = o."nameI18n"
  FROM "markets" AS o
  WHERE (m."id" = fih_id AND o."id" = woof_id) OR (m."id" = woof_id AND o."id" = fih_id);

  -- 代码互换（code 唯一，先挪到临时代码）
  UPDATE "markets" SET "code" = '__SWAP_FIH_WOOF__' WHERE "id" = fih_id;
  UPDATE "markets" SET "code" = 'FIH' WHERE "id" = woof_id;
  UPDATE "markets" SET "code" = 'WOOF' WHERE "id" = fih_id;
END $$;
