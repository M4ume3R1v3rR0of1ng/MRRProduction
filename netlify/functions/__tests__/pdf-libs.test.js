import { describe, it, expect } from "vitest";
import { loadServerPdfLibs } from "../_shared/pdfLibs.js";
import { buildJobReportPdf } from "../../../src/features/jobs/jobReportPdf.js";

// The REVISED AccuLynx report failed on Netlify ("module is not defined in ES
// module scope") because the PDF libraries were dynamically imported inside a
// packaged function. The server now loads them with require() and passes them in.
describe("server PDF libraries", () => {
  it("loads jsPDF and the table plugin as functions", () => {
    const { jsPDF, autoTable } = loadServerPdfLibs();
    expect(typeof jsPDF).toBe("function");
    expect(typeof autoTable).toBe("function");
  });

  it("builds a revised job report with them", async () => {
    const { base64, filename } = await buildJobReportPdf(
      { id: "j1", title: "Lance Smith", po: "22424", mats: [], status: "completed" },
      [],
      null,
      [],
      { name: "Test Roofing", branding: {} },
      { revised: { from: 41.58, at: "2026-11-30T13:41:00.000Z" }, libs: loadServerPdfLibs() },
    );
    expect(filename).toMatch(/Revised/);
    expect(Buffer.from(base64, "base64").subarray(0, 5).toString()).toBe("%PDF-");
  });
});
