import { describe, expect, it } from "vitest";
import { cleanFirstName, cleanCompanyName } from "../lib/cleaning/names";
import { checkEmail } from "../lib/validation/email";
import { checkCompanyDomain } from "../lib/validation/domain";

describe("email preprocessing", () => {
  it.each([null, undefined, "", " \t "])("marks %j blank", value => {
    expect(checkEmail(value).status).toBe("blank_email");
  });
  it.each(["a", "@acme.com", "a@@acme.com", "a@localhost", "x @acme.com",
    ".a@example.com", "a..b@example.com", "a@-acme.com", "a@acme..com",
    "a@acme-.com", "a@127.0.0.1", "a".repeat(65) + "@example.com"])("rejects %s", value => {
    expect(checkEmail(value).status).toBe("malformed_email");
  });
  it("provides the same key for case and surrounding space, preserving tags and dots", () => {
    const canonical = "o'brien.a+tag@acme.co.uk";
    expect(checkEmail(" O'Brien.A+TAG@ACME.CO.UK ")).toEqual({
      status: "valid", normalized: canonical, domain: "acme.co.uk",
    });
    expect(checkEmail(canonical.toUpperCase())).toEqual(checkEmail(canonical));
  });
});

function domainResult(address: string, website: string | null) {
  const email = checkEmail(address);
  if (email.status !== "valid") throw new Error("Invalid fixture email");
  return checkCompanyDomain(email, website);
}

describe("post-fit domain checks", () => {
  it.each([
    ["jane@gmail.com", "acme.com", "personal_email"],
    ["jane@gmail.com", "gmail.com", "pass"],
    ["lee@otherco.com", "acme.com", "domain_mismatch"],
    ["pat@acme.io", "acme.com", "pass"],
    ["john@acme.com", "acme.com", "pass"],
    ["sales@uk.acme.co.uk", "https://WWW.ACME.COM/about", "pass"],
    ["sales@other.co.uk", "acme.co.uk", "domain_mismatch"],
    ["jane@gmail.com", "mail.gmail.com", "personal_email"],
    ["jane@gmail.co", "gmail.com", "domain_mismatch"],
    ["sales@alice.github.io", "bob.github.io", "domain_mismatch"],
    ["sales@acme.com", "https://acme.com@other.com", "unverified_domain"],
    ["sales@acme.com", "co.uk", "unverified_domain"],
    ["sales@acme.com", "not a URL", "unverified_domain"],
    ["sales@acme.com", null, "unverified_domain"],
    ["jane@gmail.com", null, "personal_email"],
  ])("%s with %s yields %s", (email, website, result) => {
    expect(domainResult(email!, website)).toBe(result);
  });
  it.each(["gmail.com", "googlemail.com", "yahoo.com", "ymail.com", "hotmail.com",
    "outlook.com", "live.com", "msn.com", "icloud.com", "me.com", "aol.com",
    "protonmail.com", "proton.me"])("requires an exact provider match for %s", domain => {
    expect(domainResult("jane@" + domain, "acme.com")).toBe("personal_email");
    expect(domainResult("jane@" + domain, "https://" + domain + "/")).toBe("pass");
  });
});

describe("name cleaning", () => {
  it.each([
    ["Dr. Mary Ann", "Mary"], ["Jane Smith", "Jane Smith"], ["Dr. Jane", "Jane"],
    ["Prof. John", "John"], ["👩‍💻 Mary Ann", "Mary"], ["Mary Ann ⭐", "Mary"],
    ["Élodie-Marie D’Arcy", "Élodie-Marie D’Arcy"], ["李 明", "李 明"],
    ["Drake Smith", "Drake Smith"], ["  Jane   Smith ", "Jane Smith"], ["", ""],
  ])("cleans first name %s", (input, expected) => expect(cleanFirstName(input)).toBe(expected));
  it.each(["Dr", "Prof", "Professor", "Mr", "Mrs", "Ms", "Miss", "Sir"])("handles %s with or without period", title => {
    for (const separator of [" ", ". ", "."]) expect(cleanFirstName(title + separator + "Mary Ann")).toBe("Mary");
  });
  it.each([
    ["Forceget Supply Chain Logistics - Powered by AI", "Forceget Supply Chain Logistics"],
    ["TFWW, Inc (TForce Worldwide)", "TForce Worldwide"], ["Acme Inc", "Acme"],
    ["Northwind LLC", "Northwind"], ["Example Ltd.", "Example"],
    ["Example Pte Ltd", "Example"], ["Example Co., Ltd.", "Example"],
    ["Example, L.L.P.", "Example"], ["Example L,L,P", "Example"],
    ["LTD Solutions", "LTD Solutions"], ["Zinc", "Zinc"],
    ["North-West (Europe)", "North-West (Europe)"],
  ])("cleans company %s", (input, expected) => expect(cleanCompanyName(input)).toBe(expected));
});
