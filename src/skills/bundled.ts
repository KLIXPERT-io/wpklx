/**
 * Agent skills shipped inside the wpklx binary.
 *
 * Text imports are inlined by `bun build --compile`, so `wpklx skills install`
 * needs no network access and always installs the skill that matches the
 * running binary's version. To ship another skill, add its folder under
 * `skills/` and register its files here.
 */
import wordpressRemoteCli from "../../skills/wordpress-remote-cli/SKILL.md" with { type: "text" };

export interface BundledSkill {
  /** Folder name; must match the `name` field of the SKILL.md frontmatter. */
  name: string;
  /** File contents keyed by path relative to the skill folder. */
  files: Record<string, string>;
}

export const BUNDLED_SKILLS: readonly BundledSkill[] = [
  { name: "wordpress-remote-cli", files: { "SKILL.md": wordpressRemoteCli } },
];
