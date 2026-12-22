import { AnimatePresence, PresenceContext, motion } from 'framer-motion';
import { type ReactNode, useEffect } from 'react';
import { createPortal } from 'react-dom';

/**
 * 通过 Portal 渲染到 body：祖先元素上的 transform（屏幕震动）或 backdrop-filter（bento 卡片毛玻璃）
 * 都会让 position:fixed 相对祖先定位，挂在 body 下才能始终覆盖整个视口。
 *
 * 关弹窗时只等遮罩和卡片自己的退场动画：
 *   - 弹窗内容放在空的 PresenceContext 里，不参与退场。里面带 layout 的组件（📊 市场的拖动排序行）会登记成退场成员，
 *     退场途中页面一重排（保存后顶部行情栏换了卡片）就可能一直不报完成，遮罩会永远留在页面上；
 *   - 退场一开始遮罩就不再接收点击，万一还有别的原因卡住，也只是一层透明的东西，不会挡住整个页面。
 */
export function Modal({ open, onClose, children, className = '' }: { open: boolean; onClose?: () => void; children: ReactNode; className?: string }) {
  useEffect(() => {
    if (!open || !onClose) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-[110] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, pointerEvents: 'none' }}
          onClick={onClose}
        >
          <motion.div
            role="dialog"
            className={`max-h-[92vh] w-full max-w-md overflow-y-auto rounded-3xl border border-ink-700 bg-ink-900 shadow-[0_8px_0_0_rgba(10,6,22,0.7)] ${className}`}
            initial={{ y: 30, scale: 0.96 }}
            animate={{ y: 0, scale: 1 }}
            exit={{ y: 20, scale: 0.98 }}
            onClick={(e) => e.stopPropagation()}
          >
            <PresenceContext.Provider value={null}>{children}</PresenceContext.Provider>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
