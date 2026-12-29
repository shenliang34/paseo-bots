import { describe, expect, it, vi } from "vitest";
import { botSettings, EMPTY_LIBRARY, type BotGroup, type BotSettingsValues } from "../shared/bot";
import { isBotWorkspace, startBotChat, workspacePathKey, type ChatApi } from "../shared/chat";
import { saveTeam } from "../shared/groups";
import { botWorkspaceIdentity } from "../shared/listing";
import { enableWorkspaceTeam, removeTeam, roleUpdates, syncWorkspaceRoles, teamTemplates, workspaceTeam } from "../shared/workspace-teams";
import { askBot, listBots } from "../server/tools/bots";
import { fakeHost, makeBot, NOW } from "./helpers";

const project = { id: "w-a", directory: "/game/a", name: "Game" };
const template: BotGroup = {
  id: "studio", name: "Studio", logo: null, instructions: "Prototype first.",
  memberIds: ["bot-designer", "bot-lead"], leadId: "bot-lead", createdAt: NOW, updatedAt: NOW,
};
function base(): BotSettingsValues {
  return {
    bots: [
      makeBot({ id: "bot-lead", name: "Lead", model: "model", soul: "Ship it", cwd: "/home", pinned: true,
        alwaysAllow: ["tools/run"], mcpServerIds: ["private"], apps: ["mail"], skillIds: ["specific"],
        routines: [{ id: "r", name: "cron", prompt: "run", enabled: true, resultsChatId: "chat", schedule: { kind: "interval", minutes: 10 }, createdAt: NOW }] }),
      makeBot({ id: "bot-designer", name: "Designer", contactBots: "off" }),
    ],
    groups: [template], history: [],
  };
}
const enable = (v = base()) => enableWorkspaceTeam(v, project, template.id);

describe("workspace teams", () => {
  it("recognizes Windows panel paths and keeps distinct POSIX directories apart", () => {
    expect(workspacePathKey("C:/Game/")).toBe(workspacePathKey("c:\\Game"));
    expect(workspacePathKey("\\\\server\\share\\work")).toBe(workspacePathKey("//server/share/work"));
    expect(workspacePathKey("/work/A")).not.toBe(workspacePathKey("/work/a"));
    expect(workspacePathKey("/")).not.toBe(workspacePathKey(""));
  });

  it("clones a live team once, even after reloading or renaming the workspace", () => {
    const original = base();
    const values = botSettings.schema.parse(JSON.parse(JSON.stringify(enable(original))));
    expect(original.bots).toHaveLength(2);
    const copy = workspaceTeam(values, project.id)!;
    const lead = values.bots[2]!;
    expect(copy).toMatchObject({ leadId: lead.id, memberIds: values.bots.slice(2).map((b) => b.id), instructions: template.instructions });
    expect(lead).toMatchObject({ soul: "Ship it", model: "model", cwd: project.directory, hostId: null, pinned: false,
      workspaceBinding: { workspaceId: project.id, templateBotId: "bot-lead" }, memory: true, chatWorkspace: "visible",
      mcpServerIds: [], apps: [], skillIds: [], alwaysAllow: [], routines: [] });
    expect(values.bots[3].contactBots).toBe("off");
    expect(teamTemplates(values).map((g) => g.id)).toEqual([template.id]);
    expect(enableWorkspaceTeam(values, { ...project, name: "New name" }, template.id)).toBe(values);
    expect(saveTeam(values.groups!, copy.id, { ...copy, name: "Project" }, "ignored", NOW)[1].workspaceBinding).toEqual(copy.workspaceBinding);
    expect(() => saveTeam(values.groups!, null, { ...template, memberIds: [lead.id] }, "new", NOW)).toThrow();
    expect(removeTeam(values, copy.id).bots[2].workspaceBinding).toBeUndefined();
  });

  it("isolates identities and handoffs even for two workspaces with the same name and folder", async () => {
    const values = enableWorkspaceTeam(enable(), { ...project, id: "w-b" }, template.id);
    expect(new Set(values.bots.map((b) => b.id)).size).toBe(6);
    expect(new Set(values.bots.map((b) => b.name)).size).toBe(6);
    const host = fakeHost(values.bots);
    const caller = { bot: values.bots[2], agentId: "chat", host, relay: null as never };
    const peers = await listBots.run({}, caller);
    expect(peers).toContain(values.bots[3].id);
    for (const i of [0, 1, 4, 5]) {
      const bot = values.bots[i];
      expect(peers).not.toContain("id: " + bot.id + ")");
      await expect(askBot.run({ bot: bot.id, message: "Check" }, caller)).rejects.toThrow("no other bot");
    }
  });

  it("only syncs role fields, uses stable source IDs and never propagates account changes", () => {
    const v = enable();
    const copy = v.bots[2];
    const team = workspaceTeam(v, project.id)!;
    expect(syncWorkspaceRoles(v, project.id)).toBe(v);
    v.groups![0] = { ...template, instructions: "Test first." };
    v.bots[0] = { ...v.bots[0], name: "New", model: "other", modeId: "full-access", soul: "Review", contactBots: "allow",
      playbooks: [{ id: "p", name: "Check", triggers: ["test"], instructions: "check" }] };
    expect(roleUpdates(v, team)?.updates.size).toBe(1);
    const s = syncWorkspaceRoles(v, project.id);
    expect(s.bots[2]).toMatchObject({ ...copy, updatedAt: expect.any(String), soul: "Review", playbooks: v.bots[0].playbooks });
    expect(s.history[0].snapshot).toEqual(copy);
    expect(s.groups![1].instructions).toBe("Test first.");
    expect(syncWorkspaceRoles(s, project.id)).toBe(s);
    expect(syncWorkspaceRoles(removeTeam(s, template.id), project.id).bots).toEqual(s.bots);
  });

  it("rejects hidden, remote, missing and leadless templates", () => {
    for (const patch of [{ asTemplate: false }, { leadId: null }]) {
      expect(() => enable({ ...base(), groups: [{ ...template, ...patch }] })).toThrow();
    }
    const values = base();
    values.bots[1].hostId = "remote";
    expect(() => enable(values)).toThrow();
    expect(() => enable({ ...values, groups: [] })).toThrow();
  });

  it("places chats directly in the exact workspace without claiming its unrelated agents or falling back", async () => {
    const bot = enable().bots[2];
    const snapshot = { projectRootPath: "/game", projectId: "p", workspaceDirectory: project.directory, title: bot.name };
    const handle = { refresh: vi.fn(async () => snapshot), setMetadata: vi.fn(), agents: { create: vi.fn(async () => ({ id: "chat" })) } };
    const api = { workspaces: { ref: vi.fn(() => handle), create: vi.fn() } } as unknown as ChatApi;
    const start = () => startBotChat(api, { bot, placement: { path: project.directory, projectRoot: null }, workspaceId: "stale",
      library: EMPTY_LIBRARY, systemPrompt: "Hello" });
    expect(await start()).toBe("chat");
    expect(api.workspaces.ref).toHaveBeenCalledWith(project.id);
    expect(handle.setMetadata).not.toHaveBeenCalled();
    expect(isBotWorkspace(snapshot, botWorkspaceIdentity(bot))).toBe(false);
    expect(handle.agents.create).toHaveBeenCalledWith(expect.objectContaining({ labels: expect.objectContaining({ "paseo-bots.bot": bot.id }) }));
    snapshot.workspaceDirectory = "/other";
    await expect(start()).rejects.toThrow("unavailable");
    expect(api.workspaces.create).not.toHaveBeenCalled();
    expect(handle.agents.create).toHaveBeenCalledTimes(1);
  });
});
