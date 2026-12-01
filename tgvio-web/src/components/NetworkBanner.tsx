import { WifiSlashIcon } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";
import { spring } from "../lib/motion";
import { toast } from "../stores/toast";

export function NetworkBanner() {
  const client = useQueryClient();
  const [offline, setOffline] = useState(() => (typeof navigator !== "undefined" ? !navigator.onLine : false));

  useEffect(() => {
    const onOffline = (): void => setOffline(true);
    const onOnline = (): void => {
      setOffline(false);
      toast.info("网络已恢复", "正在刷新最新数据");
      void client.invalidateQueries({ refetchType: "active" });
    };
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, [client]);

  return (
    <AnimatePresence>
      {offline && (
        <motion.div
          role="status"
          className="fixed left-1/2 top-[max(0.75rem,env(safe-area-inset-top))] z-70 flex -translate-x-1/2 items-center gap-2 rounded-full bg-danger px-4 py-1.5 text-[12.5px] font-medium text-white shadow-lg"
          initial={{ opacity: 0, y: -16 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -16 }}
          transition={spring.snappy}
        >
          <WifiSlashIcon size={15} weight="bold" />
          <span>网络已断开，恢复后将自动重连</span>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
