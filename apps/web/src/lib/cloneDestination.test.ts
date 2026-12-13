import { describe, expect, it } from "vite-plus/test";

import { getCloneSuggestion } from "./cloneDestination";

describe("clone destinations", () => {
  const input = {
    remoteUrl: "git@github.com:acme/widget.git",
    settings: { addProjectBaseDirectory: "~/Code", ghqCloneLayout: false },
    includeOrganization: true,
  };

  it("keeps same-named repositories in different owner folders without the host", () => {
    expect(getCloneSuggestion(input)).toEqual({
      path: "~/Code/acme/widget",
      leafName: "widget",
      hasOrganization: true,
    });
    expect(
      getCloneSuggestion({ ...input, remoteUrl: "https://github.com/other/widget" }).path,
    ).toBe("~/Code/other/widget");
  });

  it("keeps the previous flat, link and ghq defaults when switched off", () => {
    const flat = { ...input, includeOrganization: false };
    expect(getCloneSuggestion(flat).path).toBe("~/Code/widget");
    expect(getCloneSuggestion({ ...flat, newProjectsRoot: "/projects" }).path).toBe(
      "/projects/widget",
    );
    const settings = { ...input.settings, ghqCloneLayout: true };
    expect(getCloneSuggestion({ ...flat, settings }).path).toBe("~/Code/github.com/acme/widget");
    expect(getCloneSuggestion({ ...input, settings }).path).toBe("~/Code/acme/widget");
  });

  it("keeps nested groups and avoids repeating an owner already in the base", () => {
    const settings = { ...input.settings, addProjectBaseDirectory: "C:\\Code" };
    const remoteUrl = "ssh://git@gitlab.com/group/sub/widget.git";
    expect(getCloneSuggestion({ ...input, settings, remoteUrl }).path).toBe(
      "C:\\Code\\group\\sub\\widget",
    );
    expect(
      getCloneSuggestion({
        ...input,
        settings: { ...settings, addProjectBaseDirectory: "C:\\Code\\acme" },
      }).path,
    ).toBe("C:\\Code\\acme\\widget");
  });

  it.each([
    "/srv/git/widget.git",
    "https://example.org/widget.git",
    "https://example.org/%2e%2e/widget.git",
  ])("keeps the flat suggestion without a safe owner for %s", (remoteUrl) => {
    expect(getCloneSuggestion({ ...input, remoteUrl })).toMatchObject({
      path: "~/Code/widget",
      hasOrganization: false,
    });
  });
});
