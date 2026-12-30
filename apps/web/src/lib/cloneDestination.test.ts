import { describe, expect, it } from "vite-plus/test";

import { getCloneSuggestion, githubForkLookup } from "./cloneDestination";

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

  it("uses the fork's direct parent owner but keeps the fork's checkout name", () => {
    const fork = { ...input, parentNameWithOwner: "Automattic/original" };
    expect(getCloneSuggestion(fork).path).toBe("~/Code/automattic/widget");
    expect(getCloneSuggestion({ ...fork, includeOrganization: false }).path).toBe("~/Code/widget");
    expect(
      getCloneSuggestion({
        ...fork,
        settings: { ...input.settings, addProjectBaseDirectory: "~/Code/automattic" },
      }).path,
    ).toBe("~/Code/automattic/widget");
  });

  it.each(["../escape", "group/team/name", "CON/name", "%2e%2e/name"])(
    "ignores invalid parent metadata %s",
    (parentNameWithOwner) => {
      expect(getCloneSuggestion({ ...input, parentNameWithOwner }).path).toBe("~/Code/acme/widget");
    },
  );

  it("limits automatic parent lookup to GitHub repository paths without credentials", () => {
    const expected = {
      provider: "github",
      repository: "github.com/acme/widget",
      includeForkParent: true,
    };
    expect(githubForkLookup(input.remoteUrl)).toEqual(expected);
    expect(githubForkLookup("https://user:pass@github.com/acme/widget.git?key=secret")).toEqual(
      expected,
    );
    expect(githubForkLookup("git@gitlab.com:team/widget.git")).toBeNull();
    expect(githubForkLookup("https://github.com.example.org/acme/widget")).toBeNull();
    expect(githubForkLookup("/srv/git/widget.git")).toBeNull();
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
