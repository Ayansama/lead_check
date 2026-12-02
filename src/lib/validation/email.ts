export type ValidEmail = { status: "valid"; normalized: string; domain: string };
type EmailCheck = ValidEmail | { status: "blank_email" | "malformed_email" };

const localPart = /^[a-z0-9!#$%&'*+/=?^_{}|~\x60-]+(?:\.[a-z0-9!#$%&'*+/=?^_{}|~\x60-]+)*$/i;
const hostLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

export function checkEmail(value: string | null | undefined): EmailCheck {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) return { status: "blank_email" };

  const [local, domain, extra] = normalized.split("@");
  const labels = domain?.split(".");
  if (normalized.length > 254 || local.length > 64 || !localPart.test(local) ||
      extra !== undefined || !labels || labels.length < 2 ||
      !labels.every(label => hostLabel.test(label)) || /^\d+$/.test(labels[labels.length - 1])) {
    return { status: "malformed_email" };
  }
  return { status: "valid", normalized, domain };
}
