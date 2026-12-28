import { tmdbRename } from "../api/rename";
import { syncLibrary } from "./librarySync";
import { toast } from "../stores/toast";
import { queryClient } from "./query";

const UNDO_QUERY_KEYS = [
  ["list"],
  ["get"],
  ["dirs"],
  ["organize"],
  ["organize-recent"],
  ["organize-check"],
  ["posters"],
  ["series"],
  ["rename-journal"],
  ["rename-recovery"],
  ["tgvio-inbox"],
] as const;

/** Puts one 整理 run back (rename/undo), then refreshes only affected caches. */
export async function undoRun(id: string): Promise<void> {
  try {
    const { changes, deleted } = await tmdbRename.undo(id);
    toast.success("已撤销记录中的改动", `改回了 ${changes} 项${deleted ? `；${deleted} 个删除项未恢复` : ""}`);
  } catch (error) {
    toast.error("没能全部撤销", error);
  }
  for (const key of UNDO_QUERY_KEYS) {
    void queryClient.invalidateQueries({ queryKey: key });
  }
  void syncLibrary(queryClient);
}
