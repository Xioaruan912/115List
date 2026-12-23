import { KeyboardIcon, XIcon } from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { spring } from "../../../lib/motion";

const SHORTCUT_GROUPS: Array<{ title: string; items: Array<{ keys: string; label: string }> }> = [
  {
    title: "播放与时间轴",
    items: [
      { keys: "Space / K", label: "播放或暂停" },
      { keys: "← / →", label: "快退或快进 5 秒" },
      { keys: "长按 →", label: "3 倍速快进" },
      { keys: "J / L", label: "快退或快进 10 秒" },
      { keys: ", / .", label: "暂停并逐帧步进" },
      { keys: "进度条滚轮", label: "微调进度 5 秒" },
      { keys: "0 - 9", label: "跳转百分比进度" },
      { keys: "Shift + N", label: "播放下一集" },
    ],
  },
  {
    title: "画面、音量与工具",
    items: [
      { keys: "↑ / ↓ / 滚轮", label: "调节音量 0% 至 300%" },
      { keys: "M", label: "静音切换" },
      { keys: "F / 双击", label: "全屏切换" },
      { keys: "W / T", label: "网页全屏" },
      { keys: "Z", label: "画面适应或铺满" },
      { keys: "[ / ]", label: "调整播放倍速" },
      { keys: "S / Shift + S", label: "保存截图 / 复制画面" },
      { keys: "B", label: "添加或移除书签" },
      { keys: "C / D / ?", label: "字幕 / 弹幕 / 快捷键" },
    ],
  },
];

export function PcShortcutsModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="absolute inset-0 z-40 grid place-items-center bg-black/55 p-4 backdrop-blur-[2px]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
        >
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="快捷键一览"
            className="w-full max-w-[600px] rounded-[22px] bg-[#121316]/94 p-5 text-white backdrop-blur-2xl"
            style={{ boxShadow: "inset 0 0 0 1px rgb(255 255 255 / 0.12), var(--shadow-float)" }}
            initial={{ opacity: 0, scale: 0.94, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 6 }}
            transition={spring.snappy}
            onClick={e => e.stopPropagation()}
          >
            <div className="mb-4 flex items-center justify-between gap-3 border-b border-white/10 pb-3">
              <div className="flex items-center gap-2">
                <KeyboardIcon size={18} className="text-accent" />
                <h2 className="text-[15px] font-semibold">快捷键一览</h2>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="关闭快捷键一览"
                className="grid size-8 place-items-center rounded-full text-white/75 transition-colors hover:bg-white/12 hover:text-white"
              >
                <XIcon size={16} />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
              {SHORTCUT_GROUPS.map(group => (
                <section key={group.title} className="space-y-2">
                  <h3 className="text-[12px] font-medium text-white/55">{group.title}</h3>
                  <dl className="space-y-1.5">
                    {group.items.map(item => (
                      <div key={item.keys} className="flex items-center justify-between gap-2 rounded-[10px] bg-white/[0.04] px-2.5 py-1.5">
                        <dt className="text-[12.5px] text-white/85">{item.label}</dt>
                        <dd className="shrink-0">
                          <kbd className="inline-block rounded-[8px] bg-white/10 px-2 py-0.5 font-mono text-[11px] font-medium text-white/95 tabular">
                            {item.keys}
                          </kbd>
                        </dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ))}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
