// netlify/functions/_shared/pdfLibs.js
//
// jsPDF and its table plugin, loaded for server-side report building.
//
// jobReportPdf.js loads them with a dynamic import(), which is right in the
// browser and broke on Netlify: the function packager rewrites our code between
// ES modules and CommonJS depending on its mode, and the dynamic import then
// resolved to a different build of each library than the code expected. The
// REVISED report for an AccuLynx correction failed with "module is not defined in
// ES module scope", and a local package of the same function fails with
// "autoTable is not a function".
//
// require() always resolves to the libraries' CommonJS builds, which is what Node
// is meant to load, so the server asks for those explicitly and hands them to the
// report builder. `require` exists when the packager emitted CommonJS; otherwise
// one is made from this module's URL. The literal specifiers are also what lets
// the packager see these libraries and ship them with the function.

import { createRequire } from "node:module";

function nodeRequire() {
  // eslint-disable-next-line no-undef -- present only when packaged as CommonJS
  if (typeof require === "function") return require;
  return createRequire(import.meta.url);
}

/** { jsPDF, autoTable }, ready to pass as buildJobReportPdf's opts.libs. */
export function loadServerPdfLibs() {
  const req = nodeRequire();
  const jspdf = req("jspdf");
  const plugin = req("jspdf-autotable");
  const jsPDF = jspdf.jsPDF || jspdf.default?.jsPDF || jspdf.default;
  const autoTable =
    typeof plugin.autoTable === "function"
      ? plugin.autoTable
      : typeof plugin.default === "function"
        ? plugin.default
        : plugin.default?.autoTable;
  if (typeof jsPDF !== "function" || typeof autoTable !== "function") {
    throw new Error("PDF libraries did not load (jsPDF or autoTable missing).");
  }
  return { jsPDF, autoTable };
}
