import { parse } from "tldts";
import type { ValidEmail } from "./email";

const publicMailboxes = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "ymail.com", "hotmail.com",
  "outlook.com", "live.com", "msn.com", "icloud.com", "me.com", "aol.com",
  "protonmail.com", "proton.me",
]);

export function companyHost(value: string | null | undefined) {
  const website = value?.trim();
  if (!website) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(website) ? website : "https://" + website);
    if (url.username || url.password || /[\s\\]/.test(website)) return null;
    return url.hostname.replace(/\.$/, "");
  } catch {
    return null;
  }
}

export function checkCompanyDomain(email: ValidEmail, website: string | null | undefined) {
  const host = companyHost(website);
  if (publicMailboxes.has(email.domain)) return email.domain === host ? "pass" : "personal_email";
  if (!host) return "unverified_domain";

  const options = { allowPrivateDomains: true, extractHostname: false };
  const company = parse(host, options);
  if (!company.domain || !(company.isIcann || company.isPrivate)) return "unverified_domain";
  const sender = parse(email.domain, options);
  if (sender.domain === company.domain) return "pass";
  if (publicMailboxes.has(company.domain) || (sender.domain && publicMailboxes.has(sender.domain))) {
    return "domain_mismatch";
  }
  return company.isIcann && sender.isIcann && company.domainWithoutSuffix === sender.domainWithoutSuffix
    ? "pass" : "domain_mismatch";
}
