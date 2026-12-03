// Same header order as the assignment CSV. All generated values are synthetic.
export const headers =
  "First Name,Last Name,Full Name,Title,Organization,Email,Business Status,Domain Settings,Mobile Phone,Location,Country,State,City,Seniority,Department,LinkedIn,Last Updated,AI Ark People ID,Company Name,Company Name for Emails,Company Employee Count,Company Size,Company Total headcount growth (12 months),Company Industry,Company Industry Tags,Company Product and Services,Company Description,Company SEO Description,Company Website,Company LinkedIn,Company LinkedIn Followers,Company X (Twitter),Company Facebook,Company Instagram,Company Type,Company Number Of Locations,Company Location,Company Country,Company State,Company City,Company Primary Phone,Company Founding Year,Company Annual Revenue,Company Total Funding,Company Last Funding Type,Company Last Funding Amount,Company Last Funding Date,Company AI Ark account ID,Company Last Updated".split(
    ",",
  );

export function fixtureRow(index) {
  const group = Math.floor(index / 10);
  const slot = index % 10;
  const company = (slot === 6 ? "retail" : "research") + (group % 120);
  const domain = company + ".com";
  const title = (slot === 7 ? "Analyst " : "Director ") + (group % 83);
  let email = `lead${index}@${domain}`;
  if (slot === 1) email = "";
  if (slot === 2) email = "invalid";
  if (slot === 3) email = `LEAD${index - 3}@${domain}`;
  if (slot === 4) email = `lead${index}@different.com`;
  if (slot === 5) email = `lead${index}@gmail.com`;
  return {
    "First Name": "Dr. Jane",
    "Last Name": "Sample",
    "Full Name": "Record " + (index + 1),
    Email: email,
    Title: title,
    "Company Name": company + " Inc",
    "Company Website": domain,
    "Company Employee Count": "100",
    "Company Country": "US",
    "Company Industry": slot === 6 ? "Retail" : "Research",
    "Company Description":
      'Synthetic profile, with "quoted" evidence.\n' + "Consumer survey and industry research. ".repeat(18),
  };
}

export function* csvChunks(rows) {
  let chunk = headers.join(",") + "\r\n";
  for (let i = 0; i < rows; i++) {
    const row = fixtureRow(i);
    chunk +=
      i % 10 === 9
        ? "wrong,width\r\n"
        : headers.map((h) => '"' + (row[h] ?? "").replaceAll('"', '""') + '"').join(",") + "\r\n";
    if (chunk.length >= 64 * 1024) {
      yield Buffer.from(chunk);
      chunk = "";
    }
  }
  if (chunk) yield Buffer.from(chunk);
}

// Ten slots exercise disjoint outcomes, including record-width import errors.
export function expectedCounts(rows) {
  const slots = Array.from({ length: 10 }, (_, i) => Math.floor(rows / 10) + Number(i < rows % 10));
  const imported = rows - slots[9];
  const survivors = imported - slots[1] - slots[2] - slots[3];
  const companyFit = survivors - slots[6];
  const titleFit = companyFit - slots[7];
  const qualified = slots[0] + slots[8];
  return {
    sourceRecords: rows,
    importErrors: slots[9],
    imported,
    preprocessed: imported,
    blankEmail: slots[1],
    malformedEmail: slots[2],
    duplicateEmail: slots[3],
    survivors,
    companyFit,
    companyNoFit: slots[6],
    companyError: 0,
    titleFit,
    titleNoFit: slots[7],
    titleError: 0,
    personalEmail: slots[5],
    domainMismatch: slots[4],
    unverifiedDomain: 0,
    postPass: qualified,
    qualified,
    finalized: imported,
  };
}

export function fixturePdf() {
  const stream = "BT /F1 12 Tf 30 100 Td (Target research companies and directors.) Tj ET\n";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = ["0000000000 65535 f "];
  for (const [i, object] of objects.entries()) {
    offsets.push(String(pdf.length).padStart(10, "0") + " 00000 n ");
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
  }
  return (
    pdf +
    `xref\n0 6\n${offsets.join("\n")}\ntrailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`
  );
}
