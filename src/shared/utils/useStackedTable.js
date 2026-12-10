// src/shared/utils/useStackedTable.js
//
// On a phone, a table that is wider than the screen is laid out as stacked rows
// instead of scrolling sideways: each row becomes a block and each cell a line
// "COLUMN NAME   value" (see .sw-stacked in tokens.css). A table that already fits
// is left as a normal table, so a short two-column list stays a list.
//
// The column names come from the table's own <thead>, copied onto each body cell
// as data-label, so no table has to be rewritten to get this. A cell that already
// carries a data-label keeps its own. Rows added later (a search narrowing, a page
// turning) are relabelled as they arrive.
//
// `wrapRef` points at the element that holds the <table> and sets the width it
// has to fit in.
import { useEffect, useLayoutEffect, useRef } from "react";
import { useMediaQuery, PHONE_QUERY } from "./useMediaQuery";

const AUTO = "data-auto-label";

function headerLabels(table) {
  const rows = table.tHead?.rows;
  if (!rows || rows.length === 0) return [];
  const labels = [];
  for (const th of rows[rows.length - 1].cells) {
    const text = (th.innerText ?? th.textContent ?? "").replace(/\s+/g, " ").trim();
    for (let i = 0; i < (th.colSpan || 1); i++) labels.push(text);
  }
  return labels;
}

export function applyLabels(table) {
  const labels = headerLabels(table);
  const bodies = [...table.tBodies, ...(table.tFoot ? [table.tFoot] : [])];
  for (const body of bodies) {
    for (const row of body.rows) {
      let col = 0;
      for (const cell of row.cells) {
        const span = cell.colSpan || 1;
        // A cell spanning most of the row (an empty-state message, a group
        // heading) is not a value in one column, so it gets no label.
        const label = span < labels.length / 2 + 1 ? labels[col] || "" : "";
        if (!cell.hasAttribute("data-label") || cell.hasAttribute(AUTO)) {
          cell.setAttribute("data-label", label);
          cell.setAttribute(AUTO, "");
        }
        col += span;
      }
    }
  }
}

// Labels the table, stacks it if it overflows `wrap`, and keeps doing so as the
// width or the rows change. Returns the teardown.
function watch(wrap, table) {
  // Lay the table out normally for a moment to see whether it fits. Both changes
  // happen before the browser paints, so nothing flickers.
  const fit = () => {
    applyLabels(table);
    table.classList.remove("sw-stacked");
    table.classList.toggle("sw-stacked", table.scrollWidth > wrap.clientWidth + 1);
  };
  fit();

  let lastWidth = wrap.clientWidth;
  const ro =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(() => {
          if (wrap.clientWidth === lastWidth) return;
          lastWidth = wrap.clientWidth;
          fit();
        })
      : null;
  ro?.observe(wrap);
  // Rows and text only: the attributes fit() writes must not re-trigger it.
  const mo = typeof MutationObserver !== "undefined" ? new MutationObserver(fit) : null;
  mo?.observe(table, { childList: true, subtree: true, characterData: true });

  return () => {
    ro?.disconnect();
    mo?.disconnect();
    table.classList.remove("sw-stacked");
  };
}

export function useStackedTable(wrapRef) {
  const phone = useMediaQuery(PHONE_QUERY);
  // The table can appear after the first render (an empty list filling in), so
  // this checks every render but only rebuilds when the table element or the
  // screen class actually changed.
  const setup = useRef({ table: null, phone: null, cleanup: null });

  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const table = wrap?.querySelector("table") || null;
    const s = setup.current;
    if (s.table === table && s.phone === phone) return;
    s.cleanup?.();
    s.table = table;
    s.phone = phone;
    s.cleanup = table && phone ? watch(wrap, table) : null;
  });

  useEffect(
    () => () => {
      setup.current.cleanup?.();
      setup.current = { table: null, phone: null, cleanup: null };
    },
    [],
  );
}
