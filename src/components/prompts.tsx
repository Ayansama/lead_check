"use client";

import { useState } from "react";
import { Button } from "./ui/button";
import { Textarea } from "./ui/textarea";
import { Card, CardContent } from "./ui/card";
import { Notice } from "./common";
import { json, message, request } from "./request";

export type Drafts = { companyPrompt: string | null; titlePrompt: string | null; model: string | null };
export type Snapshot = {
  companyPrompt: string;
  titlePrompt: string;
  companyHash: string;
  titleHash: string;
  model: string;
};
export function Prompts({
  base,
  drafts,
  run,
  ready,
  onStarted,
  onFiles,
  onDrafts,
}: {
  base: string;
  drafts: Drafts;
  run: Snapshot | null;
  ready: boolean;
  onStarted: (snapshot: Snapshot) => void;
  onFiles: () => void;
  onDrafts: (drafts: Drafts) => void;
}) {
  const [company, setCompany] = useState(drafts.companyPrompt ?? "");
  const [title, setTitle] = useState(drafts.titlePrompt ?? "");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const dirty = company !== (drafts.companyPrompt ?? "") || title !== (drafts.titlePrompt ?? "");
  async function act(action: "Generate prompts" | "Save drafts" | "Start qualification") {
    setBusy(action);
    setError("");
    setFeedback("");
    try {
      if (action === "Generate prompts" || dirty) {
        const pair = await request<Drafts>(
          base + "/prompts",
          action === "Generate prompts"
            ? { method: "POST" }
            : json("PATCH", { companyPrompt: company, titlePrompt: title }),
        );
        setCompany(pair.companyPrompt ?? "");
        setTitle(pair.titlePrompt ?? "");
        onDrafts(pair);
      }
      if (action === "Start qualification")
        onStarted(await request<Snapshot>(base + "/runs", { method: "POST" }));
      else setFeedback(action === "Save drafts" ? "Drafts saved." : "Prompts ready for review.");
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy("");
    }
  }
  return (
    <div className="stack">
      <div>
        <h2>{run ? "Prompts used for this run" : "Qualification prompts"}</h2>
        <p className="muted mt-1">
          {run
            ? "Frozen at the start of qualification."
            : "Review both drafts before starting qualification."}
        </p>
      </div>
      {!ready && !run && (
        <div>
          <Button variant="outline" onClick={onFiles}>
            Upload campaign files
          </Button>
        </div>
      )}
      {!run && !drafts.model && ready && (
        <div>
          <Button disabled={!!busy} onClick={() => act("Generate prompts")}>
            {busy ? "Generating…" : "Generate prompts"}
          </Button>
        </div>
      )}
      {(run || drafts.model) && (
        <>
          <p className="muted">Model · {run?.model ?? drafts.model}</p>
          {(["company", "title"] as const).map((key) => (
            <Card key={key}>
              <CardContent className="field">
                <label htmlFor={key + "-prompt"}>
                  {key === "company" ? "Company-fit prompt" : "Title-fit prompt"}
                </label>
                {run ? (
                  <>
                    <pre id={key + "-prompt"} className="whitespace-pre-wrap break-words font-sans text-sm">
                      {run[`${key}Prompt`]}
                    </pre>
                    <small className="break-all text-muted-foreground">SHA-256 · {run[`${key}Hash`]}</small>
                  </>
                ) : (
                  <Textarea
                    id={key + "-prompt"}
                    rows={7}
                    className="min-h-36"
                    value={key === "company" ? company : title}
                    disabled={!!busy}
                    onChange={(e) => {
                      (key === "company" ? setCompany : setTitle)(e.target.value);
                      setFeedback("");
                    }}
                  />
                )}
              </CardContent>
            </Card>
          ))}
          {!run && (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={!!busy || !dirty || !company.trim() || !title.trim()}
                onClick={() => act("Save drafts")}
              >
                Save drafts
              </Button>
              <Button
                disabled={!!busy || !company.trim() || !title.trim()}
                onClick={() => act("Start qualification")}
              >
                Start qualification
              </Button>
            </div>
          )}
        </>
      )}
      {error && <Notice>{error} Check the input or provider configuration and retry.</Notice>}
      <p role="status" className="muted">
        {busy ? busy + "…" : feedback}
      </p>
    </div>
  );
}
