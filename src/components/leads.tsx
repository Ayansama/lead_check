"use client";

import { useState, useEffect } from "react";
import { Download } from "lucide-react";
import { Button } from "./ui/button";
import { NativeSelect } from "./ui/native-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./ui/table";
import { label, Notice, Status } from "./common";
import { message, request } from "./request";
import type { leads } from "@/lib/db/schema";

type Result = { total: number; leads: (typeof leads.$inferSelect)[] };
const filters = {
  companyFit: ["fit", "no_fit", "error"],
  titleFit: ["fit", "no_fit", "error"],
  status: ["qualified", "dropped", "pending", "error"],
};
const names = { companyFit: "Company fit", titleFit: "Title fit", status: "Status" };
export function Leads({
  base,
  terminal,
  revision,
  onPrompts,
}: {
  base: string;
  terminal: boolean;
  revision: string;
  onPrompts: () => void;
}) {
  const [selected, setSelected] = useState({ companyFit: "", titleFit: "", status: "" });
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<{ key: string; data?: Result; error?: string }>();
  const [retry, setRetry] = useState(0);
  const params = new URLSearchParams({ page: String(page), pageSize: "25" });
  for (const [key, value] of Object.entries(selected)) if (value) params.set(key, value);
  const url = base + "/leads?" + params;
  useEffect(() => {
    const controller = new AbortController();
    request<Result>(url, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setResult({ key: url, data });
      })
      .catch((e) => {
        if (!controller.signal.aborted) setResult({ key: url, error: message(e) });
      });
    return () => controller.abort();
  }, [url, revision, retry]);
  const current = result?.key === url ? result : undefined;
  const data = current?.data;
  return (
    <section className="panel">
      <div className="section-head">
        <h2>Lead results</h2>
        {terminal && (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={onPrompts}>
              View prompts used
            </Button>
            <Button asChild>
              <a href={base + "/export"} download>
                <Download />
                Export qualified CSV
              </a>
            </Button>
          </div>
        )}
      </div>
      <div className="flex flex-wrap gap-3 border-t px-5 py-3">
        {terminal && <div className="flex w-full flex-wrap items-center gap-2">
          <Button size="sm" variant={selected.status === "qualified" ? "default" : "outline"} onClick={() => { setSelected({ companyFit: "", titleFit: "", status: "qualified" }); setPage(1); }}>Qualified leads</Button>
          {Object.values(selected).some(Boolean) && <Button size="sm" variant="ghost" onClick={() => { setSelected({ companyFit: "", titleFit: "", status: "" }); setPage(1); }}>Clear filters</Button>}
        </div>}
        {(Object.keys(filters) as (keyof typeof filters)[]).map((key) => (
          <div key={key} className="field">
            <label htmlFor={key}>{names[key]}</label>
            <NativeSelect
              id={key}
              value={selected[key]}
              onChange={(e) => {
                setSelected({ ...selected, [key]: e.target.value });
                setPage(1);
              }}
            >
              <option value="">All</option>
              {filters[key].map((v) => (
                <option key={v} value={v}>
                  {label(v)}
                </option>
              ))}
            </NativeSelect>
          </div>
        ))}
      </div>
      {current?.error ? (
        <Notice>
          {current.error}{" "}
          <Button variant="outline" onClick={() => setRetry(retry + 1)}>
            Retry
          </Button>
        </Notice>
      ) : !data ? (
        <p role="status" className="muted p-5">
          Loading leads…
        </p>
      ) : (
        <>
          <Table>
            <TableHeader>
              <TableRow>
                {["Email", "First name", "Company", "Title", "Company fit", "Title fit", "Outcome"].map(
                  (h) => (
                    <TableHead key={h}>{h}</TableHead>
                  ),
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.leads.map((row) => (
                <TableRow key={row.id}>
                  <TableCell>{row.raw.Email || "—"}</TableCell>
                  <TableCell>{row.cleanFirstName ?? row.raw["First Name"]}</TableCell>
                  <TableCell>{row.cleanCompanyName ?? row.raw["Company Name"]}</TableCell>
                  <TableCell>{row.raw.Title}</TableCell>
                  <TableCell>{row.companyFit ? <Status value={row.companyFit} /> : row.dropReason ? "Not evaluated" : "Pending"}</TableCell>
                  <TableCell>{row.titleFit ? <Status value={row.titleFit} /> : row.dropReason ? "Not evaluated" : "Pending"}</TableCell>
                  <TableCell>
                    {row.dropReason ? label(row.dropReason) : row.qualified ? "Qualified" : "Pending"}
                    {(row.companyError || row.titleError) && (
                      <p className="max-w-xs whitespace-normal text-xs text-destructive">
                        {row.companyError || row.titleError}
                      </p>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {data.total === 0 && <p className="empty muted">No leads match these filters.</p>}
          <div className="section-head border-t">
            <p className="muted">
              {data.total ? (page - 1) * 25 + 1 : 0}–{Math.min(page * 25, data.total)} of {data.total} leads
            </p>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                Previous
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={page * 25 >= data.total}
                onClick={() => setPage(page + 1)}
              >
                Next
              </Button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
