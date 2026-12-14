// Compass CHC acceptance-scenario harness: the same real runtime and application operations as
// the Infoshare+ harness, with Compass's simulated passage of time (daily governed data rather
// than monthly ARR). Task completions are stamped with the simulated date so the simulated world
// responds from when the work was actually done.
import { pool, q } from "../../src/lib/db";
import type { Reasoner } from "../../src/lib/agents/types";
import { RulesReasoner } from "../../src/lib/agents/reasoners/rules";
import { Scenario } from "../infoshare/scenario";
import { advanceThrough } from "./advance";

export class CompassScenario extends Scenario {
  constructor(start = "2026-12-10T08:00:00Z", reasoner: Reasoner = new RulesReasoner()) { super(start, reasoner); }

  override async completeTasks(email: string, titleLike: string, note = "Done") {
    const n = await super.completeTasks(email, titleLike, note);
    await q(pool("owner"), "update actions set completed_at = $2 where status = 'done' and title ilike $1 and completed_at > $2", [titleLike, this.clockNow]);
    return n;
  }

  /** Move the clock and load simulated governed data through the new date. */
  override async advanceTo(iso: string) {
    this.clockNow = new Date(iso);
    const sync = await pool("sync").connect();
    const owner = await pool("owner").connect();
    try { await sync.query("begin"); await advanceThrough(sync, owner, iso.slice(0, 10)); await sync.query("commit"); }
    catch (e) { await sync.query("rollback"); throw e; }
    finally { sync.release(); owner.release(); }
  }
}
