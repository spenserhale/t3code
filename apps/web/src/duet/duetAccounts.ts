import {
  BROWSER_PROFILE_MAX_COUNT,
  BROWSER_PROFILE_NAME_MAX_LENGTH,
  type BrowserProfile,
} from "@t3tools/contracts/browserProfile";

export const DUET_URL = "https://claude.ai/duet";
/** claude.ai sends a signed-out /duet here itself; a new account starts on it directly. */
export const DUET_LOGIN_URL = "https://claude.ai/login?returnTo=%2Fduet";

/**
 * A Claude Duet account is a browser profile whose id carries this prefix, so each account has
 * its own partition and cookie jar. Settings > Browser renames, clears and removes them.
 */
const DUET_PROFILE_ID_PREFIX = "duet-";
const DUET_PROFILE_NAME_PREFIX = "Duet: ";

export interface DuetAccount {
  readonly profileId: string;
  readonly label: string;
}

export const isDuetProfileId = (profileId: string): boolean =>
  profileId.startsWith(DUET_PROFILE_ID_PREFIX);

export function duetAccountsFromProfiles(
  profiles: ReadonlyArray<BrowserProfile>,
): ReadonlyArray<DuetAccount> {
  return profiles
    .filter((profile) => isDuetProfileId(profile.id))
    .map((profile) => ({
      profileId: profile.id,
      label: profile.name.startsWith(DUET_PROFILE_NAME_PREFIX)
        ? profile.name.slice(DUET_PROFILE_NAME_PREFIX.length) || profile.name
        : profile.name,
    }));
}

/** The remembered account while it still exists, else the first one. */
export function resolveActiveDuetAccount(
  accounts: ReadonlyArray<DuetAccount>,
  rememberedProfileId: string | null,
): DuetAccount | null {
  return (
    accounts.find((account) => account.profileId === rememberedProfileId) ?? accounts[0] ?? null
  );
}

export function nextDuetAccountLabel(accounts: ReadonlyArray<DuetAccount>): string {
  const taken = new Set(accounts.map((account) => account.label));
  for (let index = accounts.length + 1; ; index += 1) {
    const label = `Account ${index}`;
    if (!taken.has(label)) return label;
  }
}

/** Appends a Duet profile, or null when the profile limit is reached. */
export function appendDuetProfile(
  userProfiles: ReadonlyArray<BrowserProfile>,
  label: string,
  uuid: string,
): { readonly profiles: ReadonlyArray<BrowserProfile>; readonly profile: BrowserProfile } | null {
  if (userProfiles.length >= BROWSER_PROFILE_MAX_COUNT) return null;
  const base = `${DUET_PROFILE_NAME_PREFIX}${label.trim() || "Account"}`.slice(
    0,
    BROWSER_PROFILE_NAME_MAX_LENGTH,
  );
  const taken = new Set(userProfiles.map((profile) => profile.name));
  let name = base;
  for (let index = 2; taken.has(name); index += 1) {
    const suffix = ` ${index}`;
    name = `${base.slice(0, BROWSER_PROFILE_NAME_MAX_LENGTH - suffix.length)}${suffix}`;
  }
  const profile: BrowserProfile = {
    id: `${DUET_PROFILE_ID_PREFIX}${uuid}`,
    name,
    kind: "persistent",
  };
  return { profiles: [...userProfiles, profile], profile };
}

/** Desktop preview tab id for an account's webview; never a JSON thread tab id. */
export const duetRuntimeTabId = (profileId: string): string => `duet:${profileId}`;

export const duetProfileIdOfRuntimeTab = (tabId: string): string | null =>
  tabId.startsWith("duet:") ? tabId.slice("duet:".length) : null;
