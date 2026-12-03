import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

export async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

export async function withCluster(work) {
  const dir = await mkdtemp(join(tmpdir(), "roister-scale-"));
  const data = join(dir, "db");
  const password = randomBytes(24).toString("hex");
  let started = false;
  function pg(command, args) {
    const bin = process.env.PG_BIN ? join(process.env.PG_BIN, command) : command;
    const out = spawnSync(bin, args, {
      windowsHide: true,
      encoding: "utf8",
      // On Windows the server can inherit pg_ctl's stderr pipe and keep spawnSync waiting.
      stdio: ["ignore", "ignore", command === "pg_ctl" ? "ignore" : "pipe"],
    });
    if (out.error || out.status !== 0)
      throw Error(
        `${command} failed. Set PG_BIN to your PostgreSQL bin directory. ${out.error?.message ?? out.stderr}`,
      );
  }
  try {
    const port = await freePort();
    const pw = join(dir, "password");
    await writeFile(pw, password, { mode: 0o600 });
    pg("initdb", [
      "-D",
      data,
      "-U",
      "postgres",
      "-A",
      "scram-sha-256",
      "--pwfile=" + pw,
      "-E",
      "UTF8",
      "--no-locale",
    ]);
    pg("pg_ctl", [
      "-D",
      data,
      "-l",
      join(dir, "postgres.log"),
      "-o",
      `-h 127.0.0.1 -p ${port}`,
      "-w",
      "start",
    ]);
    started = true;
    const url = `postgres://postgres:${password}@127.0.0.1:${port}/postgres?sslmode=disable`;
    const pool = new Pool({ connectionString: url });
    try {
      // Exercise a real upgrade from the scaffold, then replay all migrations.
      const old = join(dir, "initial");
      await mkdir(join(old, "meta"), { recursive: true });
      const journal = JSON.parse(await readFile("drizzle/meta/_journal.json", "utf8"));
      const first = journal.entries[0];
      await writeFile(join(old, "meta/_journal.json"), JSON.stringify({ ...journal, entries: [first] }));
      await copyFile(`drizzle/${first.tag}.sql`, join(old, first.tag + ".sql"));
      const db = drizzle(pool);
      await migrate(db, { migrationsFolder: old });
      const {
        rows: [seed],
      } = await pool.query("insert into campaigns (name) values ('Before upgrade') returning id");
      await migrate(db, { migrationsFolder: "drizzle" });
      await migrate(db, { migrationsFolder: "drizzle" });
      const {
        rows: [restored],
      } = await pool.query("select name,import_status from campaigns where id=$1", [seed.id]);
      assert.deepEqual(restored, { name: "Before upgrade", import_status: "empty" });
      await work(url);
    } finally {
      await pool.end();
    }
  } finally {
    if (started) pg("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"]);
    await rm(dir, { recursive: true, force: true });
  }
}
