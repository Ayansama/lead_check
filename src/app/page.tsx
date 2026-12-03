import Link from "next/link";
import { count, desc, eq, isNull } from "drizzle-orm";
import { ArrowUpRight, FolderOpen, Plus } from "lucide-react";
import { campaigns, leads } from "@/lib/db/schema";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Crumb, Metric, Status } from "@/components/common";

export const dynamic = "force-dynamic";

export default async function Home() {
  const { db } = await import("@/lib/db");
  const rows = await db
    .select({
      id: campaigns.id,
      name: campaigns.name,
      status: campaigns.status,
      date: campaigns.createdAt,
      imported: count(leads.id),
    })
    .from(campaigns)
    .leftJoin(leads, eq(leads.campaignId, campaigns.id))
    .where(isNull(campaigns.archivedAt))
    .groupBy(campaigns.id)
    .orderBy(desc(campaigns.createdAt), campaigns.id);
  return (
    <>
      <Crumb />
      <div className="heading">
        <div>
          <h1>Campaigns</h1>
          <p className="muted mt-2">Manage lead lists and review qualification results.</p>
        </div>
        <Button asChild>
          <Link href="/campaigns/new">
            <Plus />
            Create campaign
          </Link>
        </Button>
      </div>
      <div className="stack">
        <div className="tiles">
          <Metric name="Total campaigns" value={rows.length} />
          <Metric
            name="Processing"
            value={rows.filter((r) => ["queued", "running"].includes(r.status ?? "")).length}
          />
          <Metric
            name="Completed"
            value={rows.filter((r) => r.status?.startsWith("completed")).length}
            accent
          />
        </div>
        <section className="panel">
          <div className="section-head">
            <h2>All campaigns</h2>
          </div>
          {rows.length ? (
            <Table>
              <TableHeader>
                <TableRow>
                  {["Campaign name", "Leads", "Status", "Created"].map((h) => (
                    <TableHead key={h}>{h}</TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell>
                      <Link
                        className="inline-flex items-center gap-2 font-semibold hover:underline"
                        href={`/campaigns/${r.id}`}
                      >
                        {r.name}
                        <ArrowUpRight size={14} />
                      </Link>
                    </TableCell>
                    <TableCell>{r.imported.toLocaleString("en-US")}</TableCell>
                    <TableCell>
                      <Status value={r.status} />
                    </TableCell>
                    <TableCell>
                      {r.date?.toLocaleDateString("en-US", {
                        month: "short",
                        day: "numeric",
                        year: "numeric",
                        timeZone: "UTC",
                      })}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <div className="empty border-t">
              <span className="empty-icon">
                <FolderOpen />
              </span>
              <h2>No campaigns yet</h2>
              <p className="muted">Create your first campaign to qualify a lead list.</p>
            </div>
          )}
        </section>
      </div>
    </>
  );
}
