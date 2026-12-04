"use client";

import { useEffect, useState } from "react";
import type { getCampaign } from "@/lib/db/campaigns";
import type { CampaignProgress } from "@/lib/db/metrics";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./ui/tabs";
import { Button } from "./ui/button";
import { CampaignFiles } from "./campaign-files";
import { Crumb, Notice, Status } from "./common";
import { Leads } from "./leads";
import { Overview } from "./overview";
import { Prompts, type Drafts, type Snapshot } from "./prompts";
import { message, request } from "./request";

type Campaign = NonNullable<Awaited<ReturnType<typeof getCampaign>>>;
export function CampaignDetail({
  campaign,
  initial,
  drafts: initialDrafts,
  snapshot,
}: {
  campaign: Campaign;
  initial: CampaignProgress;
  drafts: Drafts;
  snapshot: Snapshot | null;
}) {
  const base = "/api/campaigns/" + campaign.id;
  const [data, setData] = useState(initial);
  const [frozen, setFrozen] = useState(snapshot);
  const [drafts, setDrafts] = useState(initialDrafts);
  const ready = campaign.importStatus === "preprocessed" && !!campaign.icpFilename;
  const [tab, setTab] = useState(snapshot ? "overview" : ready ? "prompts" : "files");
  const [error, setError] = useState("");
  const terminal = data.status === "completed" || data.status === "completed_with_errors";
  const polling = !!frozen && !terminal;
  useEffect(() => {
    if (!polling) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const next = await request<CampaignProgress>(base + "/progress", { signal: controller.signal });
        if (controller.signal.aborted) return;
        setData(next);
        setError("");
        if (next.status?.startsWith("completed")) return;
      } catch (e) {
        if (controller.signal.aborted) return;
        setError(message(e) + " Reconnecting…");
      }
      timer = setTimeout(refresh, 2000);
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [base, polling]);
  const visibleStatus = frozen && !data.run ? "queued" : data.status;
  return (
    <>
      <Crumb current="Campaign detail" />
      <div className="heading">
        <h1>{campaign.name}</h1>
        <Status value={visibleStatus} />
      </div>
      {error && <Notice>{error}</Notice>}
      <Tabs value={tab} onValueChange={setTab} className="gap-5">
        <TabsList variant="line" aria-label="Campaign sections" className="max-w-full">
          {["overview", "prompts", "files", "leads"].map((t) => (
            <TabsTrigger key={t} value={t}>
              {t.charAt(0).toUpperCase() + t.slice(1)}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="overview">
          <div className="stack">
            {terminal && (
              <section className="panel flex flex-wrap items-center justify-between gap-4 p-5">
                <div>
                  <h2>{data.counts.qualified.toLocaleString("en-US")} qualified leads</h2>
                  <p className="muted mt-1">From {data.counts.imported.toLocaleString("en-US")} imported leads.</p>
                </div>
                <Button onClick={() => setTab("leads")}>View lead results</Button>
              </section>
            )}
            {!frozen && (
              <div>
                <Button onClick={() => setTab(ready ? "prompts" : "files")}>
                  {ready ? "Review prompts" : "Upload files"}
                </Button>
              </div>
            )}
            <Overview data={data} />
          </div>
        </TabsContent>
        <TabsContent value="prompts" forceMount hidden={tab !== "prompts"}>
          <Prompts
            base={base}
            drafts={drafts}
            ready={ready}
            run={frozen}
            onFiles={() => setTab("files")}
            onDrafts={setDrafts}
            onStarted={(r) => {
              setFrozen(r);
              setTab("overview");
            }}
          />
        </TabsContent>
        <TabsContent value="files">
          <div className="stack">
            <div className="panel p-5 stack">
              <h2>Input files</h2>
              <dl className="grid gap-3 text-sm">
                <div>
                  <dt className="font-semibold">Leads CSV</dt>
                  <dd>{campaign.importFilename || "Awaiting upload"}</dd>
                </div>
                <div>
                  <dt className="font-semibold">ICP PDF</dt>
                  <dd>{campaign.icpFilename || "Awaiting upload"}</dd>
                </div>
              </dl>
              {(campaign.importHeaders || campaign.importSha256) && (
                <details className="border-t pt-3">
                  <summary className="cursor-pointer font-medium">Technical file details</summary>
                  {campaign.importHeaders && <p className="muted mt-3"><strong>CSV columns ({campaign.importHeaders.length}):</strong> {campaign.importHeaders.join(", ")}</p>}
                  {campaign.importSha256 && <p className="mt-3 break-all font-mono text-xs"><strong>CSV SHA-256:</strong> {campaign.importSha256}</p>}
                </details>
              )}
            </div>
            {!frozen && <CampaignFiles campaign={campaign} onSaved={() => setTab("prompts")} />}
          </div>
        </TabsContent>
        <TabsContent value="leads">
          <Leads
            base={base}
            terminal={terminal}
            revision={JSON.stringify(data.counts)}
            onPrompts={() => setTab("prompts")}
          />
        </TabsContent>
      </Tabs>
    </>
  );
}
