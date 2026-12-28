import type { PreviewLoginChoice } from "@t3tools/contracts/previewLogin";

export interface LoginChoiceGroup {
  /** The website these logins are saved for; empty when none could be read. */
  readonly host: string;
  readonly logins: readonly PreviewLoginChoice[];
}

const hostOf = (website: string) => {
  const url = website.includes("://") ? website : `https://${website}`;
  return URL.canParse(url) ? new URL(url).host.replace(/^www\./, "") : "";
};

/** Logins by the website they are saved for: the site itself, then its parent domains, then others. */
export function groupLoginChoices(
  origin: string,
  logins: readonly PreviewLoginChoice[],
): readonly LoginChoiceGroup[] {
  const site = hostOf(origin);
  const distance = (host: string) =>
    host === site ? 0 : host !== "" && site.endsWith(`.${host}`) ? 1 : 2;
  const groups = new Map<string, PreviewLoginChoice[]>();
  for (const login of logins) {
    const [nearest = ""] = login.websites
      .map(hostOf)
      .filter(Boolean)
      .toSorted((a, b) => distance(a) - distance(b));
    const saved = groups.get(nearest);
    if (saved) saved.push(login);
    else groups.set(nearest, [login]);
  }
  return [...groups]
    .toSorted(([a], [b]) => distance(a) - distance(b))
    .map(([host, saved]) => ({
      host,
      // Copies of one login sit together, where their vaults tell them apart.
      logins: saved.toSorted((a, b) => a.title.localeCompare(b.title)),
    }));
}
