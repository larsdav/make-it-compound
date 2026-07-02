/**
 * Smoke test for the sqlite-d1-adapter itself — confirms the adapter's D1
 * surface (prepare/bind/first/all/run/batch/exec) behaves like real D1
 * before it's relied on by the migration-apply and regression suites.
 * Not part of the audit's required deliverables; kept because a bug here
 * would silently invalidate every other test built on top of it.
 */
import { createSqliteD1 } from "./sqlite-d1-adapter";

describe("createSqliteD1 adapter", () => {
  it("prepare().bind().run() inserts and reports meta.changes", async () => {
    const db = createSqliteD1();
    await db.exec("CREATE TABLE t (id TEXT PRIMARY KEY, name TEXT, n INTEGER)");
    const res = await db.prepare("INSERT INTO t (id, name, n) VALUES (?, ?, ?)").bind("1", "a", 1).run();
    expect(res.success).toBe(true);
    expect(res.meta.changes).toBe(1);
  });

  it("first() returns null on no match, a plain object on match", async () => {
    const db = createSqliteD1();
    await db.exec("CREATE TABLE t (id TEXT PRIMARY KEY, name TEXT)");
    await db.prepare("INSERT INTO t (id, name) VALUES (?, ?)").bind("1", "a").run();

    const missing = await db.prepare("SELECT * FROM t WHERE id = ?").bind("999").first();
    expect(missing).toBeNull();

    const row = await db.prepare("SELECT * FROM t WHERE id = ?").bind("1").first<{ id: string; name: string }>();
    expect(row).toEqual({ id: "1", name: "a" });
    // Must be a real plain object (not null-prototype) — JSON.stringify would
    // still work either way, but Object.getPrototypeOf should be Object.prototype.
    expect(Object.getPrototypeOf(row)).toBe(Object.prototype);
  });

  it("all() returns { results, success, meta }", async () => {
    const db = createSqliteD1();
    await db.exec("CREATE TABLE t (id TEXT PRIMARY KEY, n INTEGER)");
    await db.prepare("INSERT INTO t VALUES (?, ?)").bind("1", 1).run();
    await db.prepare("INSERT INTO t VALUES (?, ?)").bind("2", 2).run();
    const res = await db.prepare("SELECT * FROM t ORDER BY id").all<{ id: string; n: number }>();
    expect(res.success).toBe(true);
    expect(res.results).toEqual([{ id: "1", n: 1 }, { id: "2", n: 2 }]);
  });

  it("run() reports changes:0 on a no-op UPDATE (WHERE matches nothing)", async () => {
    const db = createSqliteD1();
    await db.exec("CREATE TABLE t (id TEXT PRIMARY KEY, status TEXT)");
    await db.prepare("INSERT INTO t VALUES (?, ?)").bind("1", "open").run();
    const res = await db.prepare("UPDATE t SET status = 'closed' WHERE id = ? AND status = 'nope'").bind("1").run();
    expect(res.meta.changes).toBe(0);
  });

  it("UNIQUE constraint violations throw (idempotency semantics)", async () => {
    const db = createSqliteD1();
    await db.exec("CREATE TABLE t (id TEXT PRIMARY KEY, val TEXT UNIQUE)");
    await db.prepare("INSERT INTO t VALUES (?, ?)").bind("1", "a").run();
    await expect(db.prepare("INSERT INTO t VALUES (?, ?)").bind("2", "a").run()).rejects.toThrow(/UNIQUE constraint/);
  });

  it("ON CONFLICT DO NOTHING reports changes:0 on the duplicate", async () => {
    const db = createSqliteD1();
    await db.exec("CREATE TABLE t (id TEXT PRIMARY KEY, val TEXT UNIQUE)");
    const stmt = db.prepare("INSERT INTO t VALUES (?, ?) ON CONFLICT (val) DO NOTHING");
    const first = await stmt.bind("1", "a").run();
    const dup = await stmt.bind("2", "a").run();
    expect(first.meta.changes).toBe(1);
    expect(dup.meta.changes).toBe(0);
  });

  it("batch() applies all statements atomically and rolls back on failure", async () => {
    const db = createSqliteD1();
    await db.exec("CREATE TABLE t (id TEXT PRIMARY KEY, val TEXT)");
    await db.batch([
      db.prepare("INSERT INTO t VALUES (?, ?)").bind("1", "a"),
      db.prepare("INSERT INTO t VALUES (?, ?)").bind("2", "b"),
    ]);
    const all = await db.prepare("SELECT * FROM t ORDER BY id").all();
    expect(all.results).toHaveLength(2);

    // A batch with a failing statement should roll back the whole thing.
    await expect(
      db.batch([
        db.prepare("INSERT INTO t VALUES (?, ?)").bind("3", "c"),
        db.prepare("INSERT INTO t VALUES (?, ?)").bind("1", "duplicate-pk"), // PK collision
      ]),
    ).rejects.toThrow();
    const afterFailedBatch = await db.prepare("SELECT * FROM t WHERE id = ?").bind("3").first();
    expect(afterFailedBatch).toBeNull(); // rolled back, not partially applied
  });

  it("withSession() returns a wrapper exposing prepare/batch/getBookmark", async () => {
    const db = createSqliteD1();
    await db.exec("CREATE TABLE t (id TEXT PRIMARY KEY)");
    const session = db.withSession("first-primary");
    await session.prepare("INSERT INTO t VALUES (?)").bind("1").run();
    expect(session.getBookmark()).toBeNull();
    const row = await db.prepare("SELECT * FROM t WHERE id = ?").bind("1").first();
    expect(row).toEqual({ id: "1" });
  });

  it("undefined bind values are normalized to null (D1 tolerates undefined)", async () => {
    const db = createSqliteD1();
    await db.exec("CREATE TABLE t (id TEXT PRIMARY KEY, note TEXT)");
    await db.prepare("INSERT INTO t VALUES (?, ?)").bind("1", undefined).run();
    const row = await db.prepare("SELECT * FROM t WHERE id = ?").bind("1").first<{ note: string | null }>();
    expect(row?.note).toBeNull();
  });
});
