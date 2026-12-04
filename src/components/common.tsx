import Link from "next/link";
import { ChevronRight, LayoutGrid } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";

const labels: Record<string, string> = {
  running: "Processing",
  completed_with_errors: "Completed with errors",
  no_fit: "No fit",
  company_fit: "Company fit",
  title_fit: "Title fit",
  post_fit: "Post-fit checks",
  final: "Final qualification",
};

export function label(value: string) {
  return labels[value] ?? value.charAt(0).toUpperCase() + value.slice(1).replaceAll("_", " ");
}

export function Status({ value }: { value: string | null }) {
  const state = value || "draft";
  const color = ["completed", "qualified", "fit"].includes(state)
    ? "bg-green-100 text-green-900"
    : ["completed_with_errors", "error"].includes(state)
      ? "bg-amber-100 text-amber-950"
      : ["queued", "running"].includes(state)
        ? "bg-blue-100 text-blue-900"
        : "bg-muted text-muted-foreground";
  return (
    <Badge variant="secondary" className={color}>
      {label(state)}
    </Badge>
  );
}

export function Crumb({ current }: { current?: string }) {
  return (
    <div className="crumb">
      <LayoutGrid size={14} />
      <Link href="/">Campaigns</Link>
      {current && (
        <>
          <ChevronRight size={14} />
          <span>{current}</span>
        </>
      )}
    </div>
  );
}

export function Metric({ name, value, accent }: { name: string; value: number | string; accent?: boolean }) {
  return (
    <div className={accent ? "metric accent-tile" : "metric"}>
      <small>{name}</small>
      <strong>{typeof value === "number" ? value.toLocaleString("en-US") : value}</strong>
    </div>
  );
}

export function Notice({ children }: { children: React.ReactNode }) {
  return (
    <Alert variant="destructive">
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}
