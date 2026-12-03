import { createHash } from "node:crypto";
import { parse } from "tldts";
import { cleanCompanyName } from "../cleaning/names";
import { companyHost } from "../validation/domain";

export function companyProfile(row: Record<string, string>) {
  return {
    name: row["Company Name"]?.trim() || "", website: row["Company Website"]?.trim() || "",
    description: row["Company Description"]?.trim() || "", industry: row["Company Industry"]?.trim() || "",
    employees: row["Company Employee Count"]?.trim() || "", size: row["Company Size"]?.trim() || "",
    products: row["Company Product and Services"]?.trim() || "", location: row["Company Location"]?.trim() || "",
    country: row["Company Country"]?.trim() || "", segment: row["Segment"]?.trim() || "",
  };
}

const normalize = (text: string) => text.normalize("NFKC").toLowerCase().trim().replace(/\s+/g, " ");

export function companyIdentity(row: Record<string, string>, sourceRecord: number) {
  const profile = companyProfile(row);
  const host = companyHost(profile.website);
  const domain = host && parse(host, { allowPrivateDomains: true, extractHostname: false });
  let identity: (string | number)[] = ["row", sourceRecord];
  if (domain && domain.domain && (domain.isIcann || domain.isPrivate)) {
    identity = ["host", host!.replace(/^www\./, "")];
  } else {
    const name = normalize(cleanCompanyName(profile.name));
    const evidence = [normalize(profile.country || profile.location), normalize(profile.industry)];
    if (name && evidence.some(Boolean)) identity = ["name", name, ...evidence];
  }
  identity.push(normalize(profile.segment));
  const key = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
  return { key, evidenceCount: Object.values(profile).filter(Boolean).length };
}
