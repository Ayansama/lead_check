export const dynamic = "force-dynamic";

// Frequent hosting probes should not wake an idle database.
export function GET() {
  return Response.json({ ok: true });
}
