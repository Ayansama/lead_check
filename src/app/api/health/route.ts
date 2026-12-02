export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const { pool } = await import("@/lib/db");
    await pool.query("SELECT 1");

    return Response.json({ ok: true, db: "up", time: new Date().toISOString() });
  } catch {
    return Response.json({ ok: false, db: "down" }, { status: 503 });
  }
}
