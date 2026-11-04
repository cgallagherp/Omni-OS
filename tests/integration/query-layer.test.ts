// The Supabase-compatible query layer used by the ported v1 screens.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("../../src/lib/auth/session", () => ({ getViewer: async () => null }));
import { freshDb } from "./helpers";
import { closePools } from "../../src/lib/db";
import { clientFor } from "../../src/lib/supabase/server";

const sb = clientFor("user:test");
beforeAll(freshDb);
afterAll(closePools);

describe("query layer", () => {
  it("selects with filters, order, limit, single and ignores company_id", async () => {
    const { data, error } = await sb.from("crew_members").select("id, full_name, title").eq("company_id", "anything").eq("is_leadership", true).order("full_name").limit(3);
    expect(error).toBeNull();
    expect(data!.length).toBe(3);
    expect(Object.keys(data![0]).sort()).toEqual(["full_name", "id", "title"]);
    const one = await sb.from("companies").select("*").single();
    expect(one.data!.name).toBe("Infoshare+");
    const none = await sb.from("crew_members").select("*").eq("email", "nobody@example.com").maybeSingle();
    expect(none.data).toBeNull();
  });
  it("supports in, not, or, ilike, range and counts", async () => {
    const all = await sb.from("metrics").select("key", { count: "exact" }).in("key", ["arr", "nrr", "grr"]);
    expect(all.count).toBe(3);
    const head = await sb.from("metrics").select("*", { count: "exact", head: true }).not("calc", "is", null);
    expect(head.count).toBeGreaterThan(5);
    const or = await sb.from("metrics").select("key").or("key.eq.arr,key.eq.nrr");
    expect(or.data!.map((r) => r.key).sort()).toEqual(["arr", "nrr"]);
    const il = await sb.from("crew_members").select("full_name").ilike("title", "%officer%");
    expect(il.data!.length).toBeGreaterThan(3);
    const r = await sb.from("crew_members").select("id").order("sort_order").range(2, 4);
    expect(r.data!.length).toBe(3);
  });
  it("inserts, updates, upserts and deletes, dropping company_id and returning rows", async () => {
    const owner = (await sb.from("crew_members").select("id").limit(1).single()).data!.id as string;
    const ins = await sb.from("issues").insert({ company_id: "x", title: "Test issue", owner_id: owner, priority: "high" }).select().single();
    expect(ins.error).toBeNull();
    expect(ins.data!.title).toBe("Test issue");
    const up = await sb.from("issues").update({ status: "resolved", resolution: "done" }).eq("id", ins.data!.id).select().single();
    expect(up.data!.status).toBe("resolved");
    const json = await sb.from("weekly_scorecards").upsert({ week_start: "2026-11-02", rows: [{ kpi: "ARR" }], recipients: [] }, { onConflict: "week_start" }).select().single();
    expect(json.error).toBeNull();
    expect((json.data!.rows as unknown[])[0]).toEqual({ kpi: "ARR" });
    const del = await sb.from("issues").delete().eq("id", ins.data!.id);
    expect(del.error).toBeNull();
    expect((await sb.from("issues").select("id").eq("id", ins.data!.id)).data).toEqual([]);
  });
  it("reports database errors instead of throwing, and refuses embedded selects", async () => {
    const bad = await sb.from("issues").insert({ title: "no owner" });
    expect(bad.error?.message).toMatch(/null value|not-null/);
    expect(() => sb.from("issues").select("id, owner:crew_members(full_name)")).toThrow(/Embedded selects/);
  });
  it("runs as the web role, so agent-only and owner-only writes are refused", async () => {
    const r = await sb.from("agent_actions").update({ status: "approved" }).eq("status", "awaiting_approval");
    expect(r.error?.message).toMatch(/permission denied/);
  });
});
