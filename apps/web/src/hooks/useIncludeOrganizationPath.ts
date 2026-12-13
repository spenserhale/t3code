import * as Schema from "effect/Schema";

import { useLocalStorage } from "./useLocalStorage";

export function useIncludeOrganizationPath() {
  return useLocalStorage("t3code:include-organization-path:v1", false, Schema.Boolean);
}
