import { useSettings, useWorkspace, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView, SettingsCard } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { botSettings, type Bot, type BotSettingsValues } from "../../shared/bot";
import { BOT_WORKSPACE_METADATA, workspacePathKey } from "../../shared/chat";
import { groupBots } from "../../shared/groups";
import { enableWorkspaceTeam, roleUpdates, syncWorkspaceRoles, teamTemplates, templateRoster, workspaceTeam } from "../../shared/workspace-teams";
import { Avatar, AvatarTheme, TeamLogo } from "../Avatar";
import { useStrings } from "../i18n";
import { workspaceStrings } from "../i18n/workspace-teams";
import { confirmDialog, errorText, nativeTokens } from "../native";
import { Button, CardNote } from "../panel/controls";
import { chatScreen, noteNavigation, teamMapScreen } from "../screen-navigation";
import { ui, useTypeScale } from "../typography";
import { SelectRow } from "../ui/Select";

/** Resolves the panel's own host and workspace, never the active sidebar selection. */
export function WorkspaceTeamPanel({ theme: { colors }, workspaceId, layout, openScreen }: PluginWorkspacePanelProps) {
  useTypeScale();
  const t = useStrings(workspaceStrings);
  const settings = useSettings(botSettings);
  const workspace = useWorkspace(workspaceId, (w) => ({
    id: w.id, name: w.title || w.name || w.projectDisplayName, directory: w.directory,
    blocked: w.background || !!w.archivingAt || !!w.metadata?.[BOT_WORKSPACE_METADATA],
  }));
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState("");
  const compact = layout.compact;
  const muted = { color: colors.foregroundMuted, fontSize: ui(13), lineHeight: ui(19) };
  const heading = { color: colors.foreground, fontSize: ui(17), fontWeight: "600" as const };
  if (settings.status === "loading" || !workspace) return <CardNote colors={colors} text={t("title")} loading />;
  if (settings.status !== "ready") {
    return <View style={{ padding: 16, gap: 12 }}>
      <CardNote colors={colors} text={settings.error} />
      <Button colors={colors} label={t("retry")} onPress={() => void settings.reload()} />
    </View>;
  }
  if (!workspace.directory || workspace.blocked) return <CardNote colors={colors} text={t("unavailable")} />;

  const { values, saving } = settings;
  const team = workspaceTeam(values, workspaceId);
  const templates = teamTemplates(values);
  const source = templates.find((g) => g.id === selected) ?? templates[0];
  const group = team ?? source;
  const { lead, members } = group ? groupBots(group, values.bots) : { lead: null, members: [] };
  const roster = lead ? [lead, ...members] : members;
  const valid = team ? !!lead : !!source && !!templateRoster(source, values.bots);
  const moved = !!team?.workspaceBinding && workspacePathKey(team.workspaceBinding.directory) !== workspacePathKey(workspace.directory);
  const delta = team && roleUpdates(values, team);
  const changes = delta ? [
    ...roster.filter((bot) => delta.updates.has(bot.id)).map((bot) => bot.name),
    ...(delta.shared ? [t("shared")] : []),
  ] : [];

  // A conflict requires a fresh preview. Never retry a stale sync confirmation against new content.
  async function save(next: BotSettingsValues) {
    if (settings.status !== "ready" || settings.saving) return;
    setError("");
    try {
      if (!await settings.save(next, settings.revision)) {
        await settings.reload();
        setError(t("conflict"));
      }
    } catch (err) { setError(errorText(err)); }
  }
  async function sync() {
    if (await confirmDialog({
      title: t("sync"), message: [t("syncInfo"), ...changes].join("\n"),
      confirmLabel: t("sync"), cancelLabel: t("cancel"),
    })) await save(syncWorkspaceRoles(values, workspaceId));
  }
  function open(bot: Bot) {
    noteNavigation();
    openScreen(chatScreen({ botId: bot.id, chatId: null }, bot.name));
  }
  const map = () => { noteNavigation(); openScreen(teamMapScreen()); };

  return <AvatarTheme dark={nativeTokens(colors).dark}>
    <ScrollView style={{ flex: 1, backgroundColor: colors.surface0 }}
      contentContainerStyle={{ padding: compact ? 14 : 22, alignItems: "center" }}>
      <View style={{ width: "100%", maxWidth: 660, gap: 18 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 135, gap: 4 }}>
            <Text style={heading}>{workspace.name}</Text>
            <Text selectable style={muted}>{workspace.directory}</Text>
          </View>
          <Button colors={colors} label={t("map")} variant="ghost" icon="Network" onPress={map} />
        </View>
        {!team && templates.length > 1 ? <SettingsCard>
          <SelectRow colors={colors} label={t("template")} value={source.id}
            options={templates.map((g) => ({ label: g.name, value: g.id }))} onValueChange={setSelected} inModal />
        </SettingsCard> : null}
        {group ? <>
          <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 16, backgroundColor: colors.surface1, padding: 16, gap: 14 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
              <TeamLogo group={group} size={44} />
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ ...muted, color: team ? colors.statusSuccess : colors.foregroundMuted }}>{team ? t("ready") : t("template")}</Text>
                <Text style={heading}>{group.name}</Text>
              </View>
            </View>
            {!team ? <Text style={muted}>{t("details")}</Text> : null}
            {!valid || moved ? <Text style={{ ...muted, color: colors.statusWarning }}>{moved ? t("moved") : t("needsLead")}</Text> : null}
            {team ? <Button colors={colors} label={t("start")} icon="MessagesSquare" size="md" variant="default"
              disabled={!lead || moved || !openScreen} onPress={() => lead && open(lead)} />
              : <Button colors={colors} label={t("enable")} icon="Users" size="md" variant="default"
                loading={saving} disabled={!valid} onPress={() => void save(enableWorkspaceTeam(values, workspace, group.id))} />}
          </View>
          {error || settings.saveError ? <Text accessibilityRole="alert" style={{ ...muted, color: colors.statusDanger }}>{settings.saveError || error}</Text> : null}
          <View style={{ gap: 6 }}>
            <Text style={muted}>{t("members", { count: roster.length })}</Text>
            {roster.map((bot) => (
              <Pressable key={bot.id} accessibilityRole={team ? "button" : undefined}
                accessibilityLabel={team ? t("open", { name: bot.name }) : bot.name}
                disabled={!team || moved || !openScreen} onPress={() => open(bot)}
                style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12,
                  padding: 12, borderRadius: 12, backgroundColor: pressed ? colors.surface2 : colors.surface1 })}>
                <Avatar avatar={bot.avatar} size={34} />
                <View style={{ flex: 1, gap: 3 }}>
                  <Text style={{ color: colors.foreground, fontSize: ui(14), fontWeight: "600" }}>
                    {bot.name}{lead?.id === bot.id ? <Text style={{ color: colors.accent }}> · {t("lead")}</Text> : null}
                  </Text>
                  <Text numberOfLines={2} style={muted}>{bot.title || bot.description || bot.provider}</Text>
                </View>
                {team ? <Icon name="MessageSquarePlus" color={colors.foregroundMuted} size={17} /> : null}
              </Pressable>
            ))}
          </View>
          {team ? <View style={{ gap: 8 }}>
            <Text style={muted}>{delta ? t("template") + " · " + delta.source.name : t("missing")}</Text>
            {changes.length ? <Button colors={colors} label={t("sync")} icon="RefreshCw" loading={saving} onPress={() => void sync()} />
              : delta ? <Text style={muted}>{t("current")}</Text> : null}
          </View> : null}
        </> : <CardNote colors={colors} text={t("empty")} />}
      </View>
    </ScrollView>
  </AvatarTheme>;
}
