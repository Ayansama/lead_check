import { parse } from "csv-parse/sync";
import { describe, expect, it } from "vitest";
import { csvChunks, expectedCounts, headers } from "../../scripts/scale-fixture.mjs";

describe("scale fixture", () => {
  it("streams sample-shaped rows with multiline evidence and deliberate import errors", () => {
    const chunks = [...csvChunks(1000)];
    expect(chunks.length).toBeGreaterThan(1);
    expect(Math.max(...chunks.map((c) => c.length))).toBeLessThan(67_000);
    const records: string[][] = parse(Buffer.concat(chunks), { relax_column_count: true });
    expect(records.shift()).toEqual(headers);
    expect(headers).toHaveLength(49);
    expect(records).toHaveLength(1000);
    expect(records[0][headers.indexOf("Company Description")]).toContain('"quoted" evidence.\n');
    expect(records.filter((r) => r.length !== 49)).toHaveLength(100);
  });
  it("reconciles every stage, including a partial final group", () => {
    expect(expectedCounts(103)).toEqual({
      sourceRecords: 103,
      importErrors: 10,
      imported: 93,
      preprocessed: 93,
      blankEmail: 11,
      malformedEmail: 11,
      duplicateEmail: 10,
      survivors: 61,
      companyFit: 51,
      companyNoFit: 10,
      companyError: 0,
      titleFit: 41,
      titleNoFit: 10,
      titleError: 0,
      personalEmail: 10,
      domainMismatch: 10,
      unverifiedDomain: 0,
      postPass: 21,
      qualified: 21,
      finalized: 93,
    });
  });
});
