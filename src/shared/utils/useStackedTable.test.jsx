// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { applyLabels } from "./useStackedTable";

function table(html) {
  const el = document.createElement("table");
  el.innerHTML = html;
  return el;
}

describe("applyLabels", () => {
  it("copies each header onto the body cells of its column", () => {
    const t = table(`
      <thead><tr><th>Item</th><th>Qty</th><th>Price</th></tr></thead>
      <tbody><tr><td>Nails</td><td>4</td><td>$9</td></tr></tbody>`);
    applyLabels(t);
    const labels = [...t.tBodies[0].rows[0].cells].map((c) => c.dataset.label);
    expect(labels).toEqual(["Item", "Qty", "Price"]);
  });

  it("follows colSpan in the header and the body", () => {
    const t = table(`
      <thead><tr><th colspan="2">Who</th><th>When</th></tr></thead>
      <tbody><tr><td colspan="2">Sam</td><td>Mon</td></tr></tbody>`);
    applyLabels(t);
    const [who, when] = t.tBodies[0].rows[0].cells;
    expect(who.dataset.label).toBe("Who");
    expect(when.dataset.label).toBe("When");
  });

  it("leaves a full-width message cell unlabelled", () => {
    const t = table(`
      <thead><tr><th>A</th><th>B</th><th>C</th><th>D</th></tr></thead>
      <tbody><tr><td colspan="4">Nothing here</td></tr></tbody>`);
    applyLabels(t);
    expect(t.tBodies[0].rows[0].cells[0].dataset.label).toBe("");
  });

  it("keeps a label the author set, but refreshes its own", () => {
    const t = table(`
      <thead><tr><th>Name</th><th>Status</th></tr></thead>
      <tbody><tr><td data-label="Person">Ann</td><td>Open</td></tr></tbody>`);
    applyLabels(t);
    t.tHead.rows[0].cells[1].textContent = "State";
    applyLabels(t);
    const [name, status] = t.tBodies[0].rows[0].cells;
    expect(name.dataset.label).toBe("Person");
    expect(status.dataset.label).toBe("State");
  });
});
