import { newBotId, newGroupId, numberedName, pushHistory, type Bot, type BotGroup, type BotSettingsValues } from "./bot";
import { groupBots, teamLogoOf } from "./groups";

export interface TeamWorkspace {
  id: string;
  directory: string;
  name: string;
}

export function workspaceTeam(values: BotSettingsValues, workspaceId: string) {
  return values.groups?.find((team) => team.workspaceBinding?.workspaceId === workspaceId);
}

/** A regular team is a live template, so its existing editor is the single source of truth. */
export function teamTemplates(values: BotSettingsValues) {
  return (values.groups ?? []).filter((group) => !group.workspaceBinding && group.asTemplate !== false);
}

export function templateRoster(group: BotGroup, bots: readonly Bot[]) {
  const { lead, members } = groupBots(group, bots);
  if (!lead) return null;
  const roster = [lead, ...members];
  if (roster.some((bot) => bot.hostId || bot.workspaceBinding || !bot.provider)) return null;
  return roster;
}

function uniqueLabel(label: string, suffix: string, taken: Set<string>, limit: number) {
  const tail = " · " + suffix.slice(0, Math.floor(limit / 2));
  const name = numberedName(label.slice(0, limit - tail.length - 5) + tail, taken);
  taken.add(name);
  return name;
}

/** One host settings write creates all identities and their links. Retrying a save never clones twice. */
export function enableWorkspaceTeam(values: BotSettingsValues, workspace: TeamWorkspace, templateId: string, now = new Date()): BotSettingsValues {
  if (workspaceTeam(values, workspace.id)) return values;
  if (!workspace.id || !workspace.directory.trim()) throw new Error("Missing workspace location.");
  const source = teamTemplates(values).find((group) => group.id === templateId);
  const roster = source && templateRoster(source, values.bots);
  if (!source || !roster) throw new Error("Select a local team with an active lead.");
  const taken = new Set(values.bots.map((b) => b.id));
  const names = new Set(values.bots.map((b) => b.name));
  const stamp = now.toISOString();
  const suffix = workspace.name.trim() || workspace.id;
  const copies = roster.map((bot): Bot => {
    const id = newBotId(bot.name, taken);
    taken.add(id);
    return {
      ...bot,
      id,
      name: uniqueLabel(bot.name, suffix, names, 100),
      cwd: workspace.directory,
      chatWorkspace: "visible",
      workspaceBinding: { workspaceId: workspace.id, templateBotId: bot.id },
      // New identities have their own memory folders. Never clone external accounts,
      // schedules, approved commands, or tool grants into a new project.
      routines: [], apps: [], appRules: {}, alwaysAllow: [], mcpServerIds: [], skillIds: [],
      pinned: false, archived: false, createdAt: stamp, updatedAt: stamp,
    };
  });
  const groups = values.groups ?? [];
  const group: BotGroup = {
    id: newGroupId(),
    name: uniqueLabel(source.name, suffix, new Set(groups.map((g) => g.name)), 60),
    logo: teamLogoOf(source),
    workspaceBinding: { workspaceId: workspace.id, directory: workspace.directory, templateTeamId: source.id },
    instructions: source.instructions, leadId: copies[0].id, memberIds: copies.map((b) => b.id),
    createdAt: stamp, updatedAt: stamp,
  };
  return { ...values, bots: [...values.bots, ...copies], groups: [...groups, group] };
}

function role(bot: Bot) {
  return { title: bot.title, description: bot.description, soul: bot.soul, playbooks: bot.playbooks };
}

/** Preview and apply share the exact same set of changes. Roster edits remain a separate decision. */
export function roleUpdates(values: BotSettingsValues, team: BotGroup) {
  const binding = team.workspaceBinding;
  if (!binding) return null;
  const source = teamTemplates(values).find((group) => group.id === binding.templateTeamId);
  if (!source) return null;
  const updates = new Map<string, ReturnType<typeof role>>();
  const originals = new Map(values.bots.filter((b) => !b.archived && source.memberIds.includes(b.id)).map((b) => [b.id, b]));
  const { lead, members } = groupBots(team, values.bots);
  const roster = lead ? [lead, ...members] : members;
  for (const copy of roster) {
    const link = copy.workspaceBinding;
    if (!link || link.workspaceId !== binding.workspaceId) continue;
    const original = originals.get(link.templateBotId);
    if (original && JSON.stringify(role(copy)) !== JSON.stringify(role(original))) updates.set(copy.id, role(original));
  }
  return { source, updates, shared: team.instructions !== source.instructions };
}

export function syncWorkspaceRoles(values: BotSettingsValues, workspaceId: string, now = new Date()): BotSettingsValues {
  const team = workspaceTeam(values, workspaceId);
  const diff = team && roleUpdates(values, team);
  if (!team || !diff || (!diff.shared && !diff.updates.size)) return values;
  const updatedAt = now.toISOString();
  let history = values.history;
  const bots = values.bots.map((b) => {
    const update = diff.updates.get(b.id);
    if (!update) return b;
    history = pushHistory(history, b, now);
    return { ...b, ...update, updatedAt };
  });
  const groups = values.groups?.map((g) => g.id === team.id ? { ...g, instructions: diff.source.instructions, updatedAt } : g);
  return { ...values, bots, history, groups };
}

/** Deleting a team keeps its bots and chats, as in the regular team editor. */
export function removeTeam(values: BotSettingsValues, groupId: string): BotSettingsValues {
  const team = values.groups?.find((g) => g.id === groupId);
  const groups = (values.groups ?? []).filter((g) => g.id !== groupId);
  if (!team?.workspaceBinding) return { ...values, groups };
  const bots = values.bots.map((bot) => {
    if (!team.memberIds.includes(bot.id)) return bot;
    const { workspaceBinding: _binding, ...rest } = bot;
    return { ...rest, chatWorkspace: "background" as const };
  });
  return { ...values, bots, groups };
}
