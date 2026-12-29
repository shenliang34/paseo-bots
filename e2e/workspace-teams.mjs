// Run from e2e/ with node workspace-teams.mjs. Only the disposable, scripted host is used.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { startScriptedEnv } from "paseo-scripted-provider-testkit";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, "out");
fs.mkdirSync(out, { recursive: true });
const env = await startScriptedEnv({
  pluginSource: path.join(here, "node_modules", "paseo-scripted-provider"),
  extraPlugins: [{ source: path.resolve(here, ".."), id: "paseo-bots" }],
  script: JSON.parse(fs.readFileSync(path.join(here, "script.json"), "utf8")),
  extraEnv: { PATH: path.join(here, "node_modules", ".bin") + path.delimiter + process.env.PATH, PASEO_WEB_UI_ENABLED: "true" },
});

let browser;
let page;
try {
  const rpc = (method, input = {}) => env.conn.client.invokePluginRpc("paseo-bots", method, input);
  const read = () => rpc("settings.bots.read");
  const write = async (state, values) => {
    const result = await rpc("settings.bots.write", { revision: state.revision, values });
    assert.equal(result.status, "saved", result.error);
  };
  const now = new Date().toISOString();
  const group = {
    id: "team-alpha", name: "Star Studio", leadId: "bot-alpha", memberIds: ["bot-alpha", "bot-beta"],
    instructions: "Make games", createdAt: now, updatedAt: now,
  };
  const bots = group.memberIds.map((id, i) => ({
    id, avatar: { seed: id, style: "pixel" }, provider: "scripted", name: i ? "Maple" : "Orion",
    title: i ? "Gameplay and systems" : "Producer", soul: "Design a game.", createdAt: now, updatedAt: now,
  }));
  const initial = await read();
  await write(initial, { ...initial.values, bots, groups: [group] });
  const workspace = await (await env.api.workspaces.open(env.ws.work)).refresh();
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
  const wide = { width: 1260, height: 860 };
  page = await browser.newPage({ colorScheme: "dark", viewport: wide });
  const visible = (locator) => locator.filter({ visible: true }).first();
  const button = (name) => visible(page.getByRole("button", { name, exact: true }));
  const text = (label) => visible(page.getByText(label, { exact: true }));
  const shot = (name) => page.screenshot({ path: path.join(out, "workspace-" + name + ".png") });
  await page.goto("http://" + env.daemon.host + "/", { waitUntil: "domcontentloaded" });
  const allow = button(/^(允许|Allow)$/);
  const skip = text(/^(Skip setup|跳过设置)$/);
  await allow.or(skip).first().waitFor({ timeout: 60000 });
  if (await skip.isVisible()) await skip.click();
  for (let i = 0; i < 2; i++) {
    await allow.click();
    await page.waitForTimeout(700);
  }
  await text(/^(机器人|Bots)$/).waitFor();
  await page.getByText("work", { exact: true }).filter({ visible: true }).nth(1).click();
  await page.mouse.move(810, 170);
  await page.waitForTimeout(1500);
  await page.keyboard.press(process.platform === "darwin" ? "Meta+k" : "Control+k");
  await page.waitForTimeout(400);
  await page.keyboard.insertText("workspace team");
  await text(/^(工作区团队|Workspace team)$/).waitFor();
  await page.keyboard.press("Enter");
  const enable = button(/^(启用团队|Enable team)$/);
  await enable.waitFor();
  await shot("preview");
  await enable.click();
  const start = button(/^(开始团队对话|Start team chat)$/);
  await start.waitFor();
  await shot("enabled");
  const saved = await read();
  const team = saved.values.groups.find((g) => g.workspaceBinding?.workspaceId === workspace.id);
  assert.equal(team.memberIds.length, 2);
  assert.equal(saved.values.bots.length, 4);
  await page.setViewportSize({ width: 490, height: 820 });
  await page.waitForTimeout(750);
  await shot("compact");
  await page.setViewportSize(wide);

  // Simulate an edit made in another window, then explicitly review and sync.
  const next = saved.values.bots.map((bot) => bot.id === "bot-beta" ? { ...bot, title: "Level design" } : bot);
  await write(saved, { ...saved.values, bots: next });
  await page.reload({ waitUntil: "domcontentloaded" });
  const sync = button(/^(同步职责|Sync roles)$/);
  await sync.waitFor({ timeout: 20000 });
  page.once("dialog", (dialog) => dialog.accept());
  await sync.click();
  await text("Level design").waitFor({ timeout: 12000 });
  const synced = await read();
  assert.equal(synced.values.bots.length, 4);
  assert.equal(synced.values.bots.find((b) => b.id === team.memberIds[1]).title, "Level design");
  await start.click();
  const input = visible(page.locator("textarea"));
  await input.fill("Build a game");
  await input.press("Enter");
  await text(/Hello! I'm a scripted bot/).waitFor({ timeout: 20000 });
  const list = await env.api.agents.list({ filter: { labels: { "paseo-bots.bot": team.leadId } } });
  assert.equal(list.entries[0]?.agent?.workspaceId ?? list.entries[0]?.workspaceId, workspace.id);
  await shot("chat");
  console.log("Workspace activation, role sync and chat placement passed.");
} catch (error) {
  await page?.screenshot({ path: path.join(out, "workspace-failure.png") }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await env.stop();
}
