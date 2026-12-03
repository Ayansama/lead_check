import { extractText, getDocumentProxy } from "unpdf";
import { CampaignError } from "../db/campaign-lock";

export const maxPdfBytes = 5 * 1024 * 1024;
const tooLarge = () => new CampaignError("The ICP PDF exceeds the 5 MiB upload limit.", 413);

export async function readIcpPdf(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/pdf") {
    throw new CampaignError("Send the PDF as application/pdf.", 415);
  }
  if (Number(request.headers.get("content-length")) > maxPdfBytes) throw tooLarge();
  if (!request.body) throw new CampaignError("Upload a PDF with selectable text.", 400);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxPdfBytes) {
        await reader.cancel();
        throw tooLarge();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = Buffer.concat(chunks);
  if (bytes.subarray(0, 5).toString("ascii") !== "%PDF-") throw new CampaignError("Invalid PDF file.", 400);
  let doc;
  try {
    doc = await getDocumentProxy(Uint8Array.from(bytes), { isEvalSupported: false });
    if (doc.numPages > 100) throw new CampaignError("Upload an ICP of up to 100 pages.", 413);
    const { text } = await extractText(doc, { mergePages: true });
    const clean = text.replaceAll("\0", "").trim();
    if (!clean) throw new CampaignError("The PDF has no selectable text. Upload a text-based ICP.", 422);
    if (clean.length > 60000) throw new CampaignError("ICP text exceeds 60,000 characters.", 413);
    return clean;
  } catch (error) {
    if (error instanceof CampaignError) throw error;
    throw new CampaignError("Could not read the PDF. Upload a readable, unlocked PDF.", 422);
  } finally {
    await doc?.destroy();
  }
}
