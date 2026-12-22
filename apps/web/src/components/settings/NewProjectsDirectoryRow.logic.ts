import { mSource, msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";

/** Why a typed folder cannot be saved, or null. Empty is fine: it means the default folder. */
export function newProjectsDirectoryProblem(
  value: string,
  resolve: MessageResolver = mSource,
): string | null {
  const text = value.trim();
  // Either platform's absolute forms: the environments in scope may not share one.
  return text === "" || /^(~([\\/]|$)|[\\/]|[A-Za-z]:[\\/])/.test(text)
    ? null
    : resolve(msg('Use an absolute path, or one starting with "~/".'));
}
