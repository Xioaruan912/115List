import { isAdultPath, type AdultStatus } from "../api/adult";
import { passwordFor } from "../hooks/useDir";
import { useProfiles } from "../stores/profiles";
import { useSession } from "../stores/session";
import { directorySelectionActor } from "../stores/ui";
import { basePath } from "./config";
import { join } from "./path";
import { isGuest } from "./perm";
import { queryClient } from "./query";
import { receiptScopeKey } from "./transferReceiptHistory";

export function transferReceiptScope(): string | null {
  const actor = directorySelectionActor();
  const me = useSession.getState().me;
  if (!actor || !me || isGuest(me)) return null;
  const { activeId, items, ownerHasPin } = useProfiles.getState();
  const active = items.find(item => item.id === activeId);
  // Do not even retain counts for a PIN-protected or unresolved profile.
  if (activeId ? !active || active.has_pin || active.scope_unavailable : ownerHasPin) return null;
  return receiptScopeKey(JSON.stringify([me.id, me.username, activeId]), basePath);
}

export function maySaveTransferReceipt(src: string, dst: string, names: readonly string[]): boolean {
  if (!useProfiles.getState().activeId) {
    // The primary view may open before vault-path policy has arrived. Absent,
    // failed or invalidated policy is not proof that this path is public.
    const policy = queryClient.getQueryState<AdultStatus>(["adult-status"]);
    const knownList = (value: unknown) => Array.isArray(value) && value.length > 0 &&
      value.every(item => typeof item === "string" && item.length > 0);
    if (policy?.status !== "success" || policy.isInvalidated || policy.fetchStatus !== "idle" ||
        typeof policy.data?.enabled !== "boolean" ||
        (policy.data.enabled && !knownList(policy.data.path_hashes) && !knownList(policy.data.paths))) return false;
  }
  // Only use path/password data here to reject persistence; it is not passed
  // to the storage writer, even hashed.
  return ![src, dst, ...names.flatMap(name => [join(src, name), join(dst, name)])]
    .some(path => isAdultPath(path) || !!passwordFor(path));
}
