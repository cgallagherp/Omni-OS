// Reasoner selection.
//   rules        deterministic, offline, no model (tests, demos, fallback by configuration)
//   claude       Claude via the Anthropic API with the company's own credential (production)
//   claude_code  local development only: Claude Code headless (`claude -p`) under the developer's
//                own access where their terms permit. Refused in production.
import { RulesReasoner } from "./rules";
import { ClaudeReasoner } from "./claude";
import { ClaudeCodeReasoner } from "./claude-code";
import type { Reasoner } from "../types";

export function makeReasoner(kind: string, opts: { model?: string } = {}): Reasoner {
  switch (kind) {
    case "claude": return new ClaudeReasoner({ model: opts.model });
    case "claude_code":
      if (process.env.NODE_ENV === "production") throw new Error("claude_code is for local development only; production uses the Anthropic API with the company's credential");
      return new ClaudeCodeReasoner();
    default: return new RulesReasoner();
  }
}
