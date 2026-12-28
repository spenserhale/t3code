import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "~/lib/storage";

interface DuetStoreState {
  /** The account last shown, on this device. */
  readonly activeProfileId: string | null;
  /** First page for an account's webview this session; a new account starts on sign-in. */
  readonly initialUrlByProfileId: Readonly<Record<string, string>>;
  readonly activate: (profileId: string, initialUrl?: string) => void;
}

export const useDuetStore = create<DuetStoreState>()(
  persist(
    (set) => ({
      activeProfileId: null,
      initialUrlByProfileId: {},
      activate: (profileId, initialUrl) =>
        set((state) => ({
          activeProfileId: profileId,
          ...(initialUrl === undefined
            ? {}
            : {
                initialUrlByProfileId: {
                  ...state.initialUrlByProfileId,
                  [profileId]: initialUrl,
                },
              }),
        })),
    }),
    {
      name: "t3code:duet:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state) => ({ activeProfileId: state.activeProfileId }),
    },
  ),
);
