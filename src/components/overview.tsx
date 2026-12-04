import type { CampaignProgress } from "@/lib/db/metrics";
import { Check, ChevronDown } from "lucide-react";
import { Metric, label } from "./common";
import { Progress } from "./ui/progress";

const stages = [
  "Preprocess",
  "Prompts",
  "Company fit",
  "Title fit",
  "Post-fit checks",
  "Final qualification",
];
export function Overview({ data }: { data: CampaignProgress }) {
  const { counts: c, run } = data;
  const active = run?.status === "queued" || run?.status === "running";
  const terminal = data.status === "completed" || data.status === "completed_with_errors";
  const current = run ? stages.indexOf(label(run.stage)) : -1;
  const work: Record<string, [number, number]> = {
    company_fit: [c.companyFit + c.companyNoFit + c.companyError, c.survivors],
    title_fit: [c.titleFit + c.titleNoFit + c.titleError, c.companyFit],
    post_fit: [c.personalEmail + c.domainMismatch + c.unverifiedDomain + c.postPass, c.titleFit],
    final: [c.finalized, c.imported],
  };
  const [done, total] = run ? (work[run.stage] ?? [0, 0]) : [0, 0];
  const breakdown = [
    [
      "Import",
      [
        ["Source records", c.sourceRecords],
        ["Import errors", c.importErrors],
        ["Imported leads", c.imported],
      ],
    ],
    [
      "Preprocessing",
      [
        ["Blank emails", c.blankEmail],
        ["Malformed emails", c.malformedEmail],
        ["Duplicate emails", c.duplicateEmail],
        ["After preprocessing", c.survivors],
      ],
    ],
    [
      "Company fit",
      [
        ["Fit leads", c.companyFit],
        ["No-fit leads", c.companyNoFit],
        ["Lead errors", c.companyError],
        ["Unique companies evaluated", run?.companyEvaluations ?? 0],
        ["Provider requests (incl. retries)", run?.companyAttempts ?? 0],
      ],
    ],
    [
      "Title fit",
      [
        ["Fit leads", c.titleFit],
        ["No-fit leads", c.titleNoFit],
        ["Lead errors", c.titleError],
        ["Unique title/context keys evaluated", run?.titleEvaluations ?? 0],
        ["Provider requests (incl. retries)", run?.titleAttempts ?? 0],
      ],
    ],
    [
      "Post-fit checks",
      [
        ["Personal email drops", c.personalEmail],
        ["Domain mismatch drops", c.domainMismatch],
        ["Unverified domain drops", c.unverifiedDomain],
        ["Passed checks", c.postPass],
      ],
    ],
    [
      "Final qualification",
      [
        ["Finalized leads", c.finalized],
        ["Qualified leads", c.qualified],
      ],
    ],
  ] as const;
  return (
    <div className="stack">
      {active && run && (
        <section className="panel p-5 stack">
          <h2>Processing progress</h2>
          <ol className="flex flex-wrap gap-3 text-sm">
            {stages.map((s, i) => (
              <li
                key={s}
                aria-current={i === current ? "step" : undefined}
                className={i === current ? "font-bold text-primary" : "muted"}
              >
                {i < current && <Check size={13} className="inline" />} {s}
              </li>
            ))}
          </ol>
          <div className="flex justify-between gap-3 text-sm">
            <b>{label(run.stage)}</b>
            <span>
              {done} of {total} leads
            </span>
          </div>
          {run.retryAt && <p role="status">Waiting for {run.waitingProvider} quota. Next retry at {new Date(run.retryAt).toLocaleTimeString()}.</p>}
          <Progress aria-label={label(run.stage)} value={total ? (100 * done) / total : 0} />
        </section>
      )}
      <div className="tiles">
        <Metric name="Imported leads" value={c.imported} />
        <Metric name="After preprocessing" value={c.survivors} />
        <Metric name="Company fit" value={terminal || current >= 2 ? c.companyFit : "Not started"} />
        <Metric name="Title fit" value={terminal || current >= 3 ? c.titleFit : "Not started"} />
        <Metric name="Qualified leads" value={terminal ? c.qualified : "Pending"} accent={terminal} />
      </div>
      <details className="panel group/breakdown" open={terminal}>
        <summary className="section-head cursor-pointer list-none font-semibold hover:bg-muted/50 focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
          <span>Processing breakdown</span>
          <span className="ml-auto inline-flex shrink-0 items-center gap-2 text-sm font-medium text-primary">
            <span className="group-open/breakdown:hidden">Show details</span>
            <span className="hidden group-open/breakdown:inline">Hide details</span>
            <ChevronDown size={18} aria-hidden="true" className="group-open/breakdown:rotate-180" />
          </span>
        </summary>
        <div className="grid border-t sm:grid-cols-2 xl:grid-cols-3">
          {breakdown.map(([title, rows]) => (
            <section key={title} className="p-5">
              <h3 className="mb-3 font-semibold">{title}</h3>
              <dl className="space-y-2">
                {rows.map(([name, n]) => (
                  <div key={name} className="flex justify-between gap-4 text-sm">
                    <dt className="text-muted-foreground">{name}</dt>
                    <dd className="font-medium tabular-nums">{n.toLocaleString("en-US")}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </details>
    </div>
  );
}
