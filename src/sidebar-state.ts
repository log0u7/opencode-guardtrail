import type { Plugin } from "@opencode/plugin/tui";
import { createStore, produce } from "solid-js/store";

type SidebarState = { collapsed: boolean };

/** RPC client subset used for the durable fallback. */
export type SidebarRpc = {
  getSidebar: (input: Record<string, never>) => Promise<{ collapsed: boolean }>;
  setSidebar: (input: { collapsed: boolean }) => Promise<{ ok: boolean }>;
};

/** Collapse state for the guardtrail sidebar: durable via the host's TUI
 * storage when available. Scoped npm ids hit a host-side segment validation
 * error (anomalyco/opencode#62634), so the fallback persists through the
 * setup side over RPC (see src/lib/persist.ts), degrading to in-memory. */
export function createSidebarState(
  storage: Plugin.Context["storage"],
  guardtrail?: SidebarRpc,
): readonly [
  { readonly collapsed: boolean },
  (mutation: (draft: SidebarState) => void) => Promise<void>,
] {
  try {
    return storage.store("guardtrail-sidebar", { initial: { collapsed: true } });
  } catch {
    const [store, setStore] = createStore<SidebarState>({ collapsed: true });
    if (guardtrail) {
      void guardtrail
        .getSidebar({})
        .then((state) => {
          if (state.collapsed !== store.collapsed) {
            setStore(
              produce((draft: SidebarState) => {
                draft.collapsed = state.collapsed;
              }),
            );
          }
        })
        .catch(() => {});
    }
    return [
      store,
      (mutation: (draft: SidebarState) => void) => {
        setStore(produce((draft: SidebarState) => mutation(draft)));
        if (guardtrail) {
          void guardtrail.setSidebar({ collapsed: store.collapsed }).catch(() => {});
        }
        return Promise.resolve();
      },
    ] as const;
  }
}
