import { existsSync, lstatSync, mkdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { BUNDLED_SKILLS, type BundledSkill } from "../skills/bundled.ts";
import { CliError, ExitCode } from "../helpers/error.ts";
import { logger } from "../helpers/logger.ts";
import { showSkillsHelp } from "./help.ts";

interface AgentDef {
  id: string;
  aliases?: string[];
  label: string;
  /** Skills folder relative to the home directory. */
  userDir: string;
  /** Skills folder relative to the project directory (`--project`). */
  projectDir: string;
  /** Home-relative folder whose presence means the agent is set up on this machine. */
  marker?: string;
}

/**
 * Where each coding agent loads skills from. Codex, Gemini CLI and OpenCode
 * all read the shared `.agents/skills` folder, so they share one install;
 * Claude Code and Cursor each have their own folder.
 */
const AGENTS: readonly AgentDef[] = [
  { id: "claude", aliases: ["claude-code"], label: "Claude Code", userDir: ".claude/skills", projectDir: ".claude/skills", marker: ".claude" },
  { id: "codex", label: "Codex", userDir: ".agents/skills", projectDir: ".agents/skills", marker: ".codex" },
  { id: "cursor", label: "Cursor", userDir: ".cursor/skills", projectDir: ".cursor/skills", marker: ".cursor" },
  { id: "gemini", aliases: ["gemini-cli"], label: "Gemini CLI", userDir: ".agents/skills", projectDir: ".agents/skills", marker: ".gemini" },
  { id: "opencode", label: "OpenCode", userDir: ".agents/skills", projectDir: ".agents/skills", marker: join(".config", "opencode") },
  { id: "agents", aliases: ["universal", "other"], label: "other agents", userDir: ".agents/skills", projectDir: ".agents/skills" },
];

const SHARED_AGENT = AGENTS.find((a) => a.id === "agents")!;

const AGENT_IDS = AGENTS.map((a) => a.id).concat("all").join(", ");

const ACTIONS: Record<string, "list" | "install" | "uninstall" | "help"> = {
  list: "list",
  ls: "list",
  install: "install",
  add: "install",
  update: "install",
  uninstall: "uninstall",
  remove: "uninstall",
  rm: "uninstall",
  help: "help",
};

export interface SkillsOptions {
  action: "list" | "install" | "uninstall" | "help";
  /** Skills to act on; every bundled skill when empty. */
  names: string[];
  /** Agent ids from --agent; auto-detect when empty. */
  agents: string[];
  project: boolean;
  dir?: string;
  quiet: boolean;
}

/** A skills folder plus the agents that read from it. */
interface Target {
  root: string;
  labels: string[];
}

function usageError(message: string): CliError {
  return new CliError(`${message}\n\nRun 'wpklx skills help' for usage.`, ExitCode.VALIDATION);
}

/** Parse `wpklx skills ...` arguments (everything after `skills`). */
export function parseSkillsArgs(args: string[]): SkillsOptions {
  const positional: string[] = [];
  const agents: string[] = [];
  let dir: string | undefined;
  let project = false;
  let quiet = false;
  let help = false;

  let i = 0;
  while (i < args.length) {
    let arg = args[i]!;
    let value: string | undefined;
    if (arg.startsWith("--") && arg.includes("=")) {
      value = arg.slice(arg.indexOf("=") + 1);
      arg = arg.slice(0, arg.indexOf("="));
    }

    const takeValue = (): string => {
      if (value === undefined) {
        const next = args[i + 1];
        if (next !== undefined && !next.startsWith("-")) {
          value = next;
          i++;
        }
      }
      if (!value) throw usageError(`${arg} requires a value.`);
      return value;
    };

    switch (arg) {
      case "--agent":
      case "-a":
        agents.push(
          ...takeValue()
            .split(",")
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean),
        );
        break;
      case "--dir":
        dir = takeValue();
        break;
      case "--project":
        project = true;
        break;
      case "--quiet":
      case "-q":
        quiet = true;
        break;
      case "--help":
      case "-h":
        help = true;
        break;
      // Global flags that may reach this command; nothing to do for them here
      case "--no-color":
      case "--verbose":
      case "--no-auto-update":
        break;
      default:
        if (arg.startsWith("-")) throw usageError(`Unknown option '${arg}' for 'wpklx skills'.`);
        positional.push(arg);
    }
    i++;
  }

  const [actionArg, ...names] = positional;
  let action: SkillsOptions["action"] = "list";
  if (actionArg !== undefined) {
    const resolved = ACTIONS[actionArg];
    if (!resolved) {
      throw usageError(`Unknown action '${actionArg}'. Use one of: list, install, uninstall, help.`);
    }
    action = resolved;
  }
  if (help) action = "help";

  if (action === "list" && names.length > 0) {
    throw usageError(`'wpklx skills list' takes no skill names.`);
  }
  for (const name of names) {
    if (!BUNDLED_SKILLS.some((s) => s.name === name)) {
      throw usageError(
        `Unknown skill '${name}'. Bundled skills: ${BUNDLED_SKILLS.map((s) => s.name).join(", ")}.`,
      );
    }
  }
  if (dir !== undefined && (agents.length > 0 || project)) {
    throw usageError(`--dir cannot be combined with --agent or --project.`);
  }

  return { action, names, agents, project, dir, quiet };
}

function resolveAgentIds(ids: string[]): AgentDef[] {
  if (ids.includes("all")) return AGENTS.filter((a) => a.marker);
  return ids.map((id) => {
    const agent = AGENTS.find((a) => a.id === id || a.aliases?.includes(id));
    if (!agent) throw usageError(`Unknown agent '${id}'. Use one of: ${AGENT_IDS}.`);
    return agent;
  });
}

/** Agents whose config folder exists in the home directory. */
function detectAgents(): AgentDef[] {
  const home = homedir();
  return AGENTS.filter((a) => a.marker && existsSync(join(home, a.marker)));
}

/** Map agents to skills folders, merging agents that share a folder. */
function toTargets(agents: readonly AgentDef[], project: boolean): Target[] {
  const base = project ? process.cwd() : homedir();
  const byRoot = new Map<string, Target>();
  for (const agent of agents) {
    const root = join(base, project ? agent.projectDir : agent.userDir);
    const target = byRoot.get(root) ?? { root, labels: [] };
    if (!target.labels.includes(agent.label)) target.labels.push(agent.label);
    byRoot.set(root, target);
  }
  return [...byRoot.values()];
}

/**
 * Folders to install into: --dir, else the --agent selection, else every
 * detected agent, else the shared `.agents/skills` folder.
 */
function installTargets(opts: SkillsOptions): Target[] {
  if (opts.dir !== undefined) return [{ root: resolve(opts.dir), labels: [] }];
  if (opts.agents.length > 0) return toTargets(resolveAgentIds(opts.agents), opts.project);

  const detected = detectAgents();
  if (detected.length > 0) return toTargets(detected, opts.project);

  logger.info(
    `No coding agent found in ${displayPath(homedir())}; using the shared .agents/skills folder.\n` +
      `Pass --agent <id> to pick one (${AGENT_IDS}).\n`,
  );
  return toTargets([SHARED_AGENT], opts.project);
}

/** Folders to inspect or clean up: --dir, else the --agent selection, else every known folder. */
function knownTargets(opts: SkillsOptions): Target[] {
  if (opts.dir !== undefined) return [{ root: resolve(opts.dir), labels: [] }];
  if (opts.agents.length > 0) return toTargets(resolveAgentIds(opts.agents), opts.project);
  return toTargets(AGENTS, opts.project);
}

function selectedSkills(opts: SkillsOptions): readonly BundledSkill[] {
  if (opts.names.length === 0) return BUNDLED_SKILLS;
  return BUNDLED_SKILLS.filter((s) => opts.names.includes(s.name));
}

function displayPath(path: string): string {
  const cwd = process.cwd();
  if (path.startsWith(cwd + sep)) return relative(cwd, path);
  const home = homedir();
  if (path === home || path.startsWith(home + sep)) return "~" + path.slice(home.length);
  return path;
}

/** True if the path exists, including a dangling symlink. */
function pathPresent(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

type SkillStatus = "up to date" | "outdated" | "not installed";

async function skillStatus(root: string, skill: BundledSkill): Promise<SkillStatus> {
  const dir = join(root, skill.name);
  if (!existsSync(dir)) return "not installed";
  for (const [rel, content] of Object.entries(skill.files)) {
    const file = Bun.file(join(dir, rel));
    if (!(await file.exists()) || (await file.text()) !== content) return "outdated";
  }
  return "up to date";
}

type InstallOutcome = "installed" | "updated" | "unchanged";

async function writeSkill(root: string, skill: BundledSkill): Promise<InstallOutcome> {
  const dir = join(root, skill.name);
  const existed = existsSync(dir);
  let changed = false;
  for (const [rel, content] of Object.entries(skill.files)) {
    const path = join(dir, rel);
    const file = Bun.file(path);
    if ((await file.exists()) && (await file.text()) === content) continue;
    // Create folders up front: Bun.write reports a permission problem as ENOENT
    mkdirSync(dirname(path), { recursive: true });
    await Bun.write(path, content);
    changed = true;
  }
  if (!changed) return "unchanged";
  return existed ? "updated" : "installed";
}

/** Prints aligned `status  path  agents` rows. */
function printRows(rows: [string, string, string][]): void {
  const w0 = Math.max(...rows.map((r) => r[0].length));
  const w1 = Math.max(...rows.map((r) => r[1].length));
  for (const [status, path, labels] of rows) {
    console.log(`  ${status.padEnd(w0)}  ${labels ? path.padEnd(w1) + "  " + labels : path}`);
  }
}

async function listSkills(opts: SkillsOptions): Promise<void> {
  const targets = knownTargets(opts);
  for (const skill of BUNDLED_SKILLS) {
    console.log(skill.name);
    const rows: [string, string, string][] = [];
    for (const target of targets) {
      rows.push([
        await skillStatus(target.root, skill),
        displayPath(join(target.root, skill.name)),
        target.labels.join(", "),
      ]);
    }
    printRows(rows);
    console.log();
  }
  console.log(`Run 'wpklx skills install' to install or update.`);
}

async function installSkills(opts: SkillsOptions): Promise<void> {
  const targets = installTargets(opts);
  const rows: [string, string, string][] = [];
  const failures: string[] = [];

  for (const target of targets) {
    for (const skill of selectedSkills(opts)) {
      const path = join(target.root, skill.name);
      try {
        const outcome = await writeSkill(target.root, skill);
        rows.push([outcome, displayPath(path), target.labels.join(", ")]);
      } catch (err) {
        failures.push(`  ${displayPath(path)}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  if (!opts.quiet && rows.length > 0) {
    printRows(rows);
    if (rows.some((r) => r[0] !== "unchanged")) {
      console.log(`\nStart a new agent session to load the skill.`);
    }
  }

  if (failures.length > 0) {
    throw new CliError(
      `Could not write the skill to:\n${failures.join("\n")}\n\n` +
        `Check that you have write access to these folders, or pick another with --dir <path>.`,
      ExitCode.GENERAL,
    );
  }
}

function uninstallSkills(opts: SkillsOptions): void {
  const targets = knownTargets(opts);
  const rows: [string, string, string][] = [];
  const failures: string[] = [];

  for (const target of targets) {
    for (const skill of selectedSkills(opts)) {
      const path = join(target.root, skill.name);
      if (!pathPresent(path)) continue;
      try {
        rmSync(path, { recursive: true, force: true });
        rows.push(["removed", displayPath(path), target.labels.join(", ")]);
      } catch (err) {
        failures.push(`  ${displayPath(path)}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  if (!opts.quiet) {
    if (rows.length > 0) printRows(rows);
    else if (failures.length === 0) console.log(`No installed skills found. Nothing to remove.`);
  }

  if (failures.length > 0) {
    throw new CliError(`Could not remove:\n${failures.join("\n")}`, ExitCode.GENERAL);
  }
}

/** Entry point for `wpklx skills ...`. */
export async function runSkills(args: string[]): Promise<void> {
  const opts = parseSkillsArgs(args);
  logger.configure({ quiet: opts.quiet, noColor: args.includes("--no-color") });

  switch (opts.action) {
    case "help":
      showSkillsHelp();
      return;
    case "list":
      await listSkills(opts);
      return;
    case "install":
      await installSkills(opts);
      return;
    case "uninstall":
      uninstallSkills(opts);
      return;
  }
}

/** True if any bundled skill is installed in a user-level agent folder. */
export function hasInstalledSkills(): boolean {
  return toTargets(AGENTS, false).some((t) =>
    BUNDLED_SKILLS.some((s) => pathPresent(join(t.root, s.name))),
  );
}
