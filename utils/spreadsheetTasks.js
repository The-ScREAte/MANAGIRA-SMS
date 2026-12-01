"use strict";

// The heavy spreadsheet work: building an .xlsx and reading one. These are pure functions
// (plain data in, plain data or bytes out) so utils/cpuPool.js can run them on a worker thread
// and keep the web server's event loop free for everybody else. With CPU_WORKERS=0 they run
// right here, as they always did. Nothing in this file touches the database.

// ---- Report Builder: the Excel file ----
// spec: { reportTitle, title, columns: [{ key, label, type, align }], header }
// values: one array per row, already formatted for export, in the columns' order.
// The sheet is made to read and print well: columns as wide as their contents (long headings wrap),
// numbers stored as numbers and centred, light borders instead of gridlines, and a print setup of
// landscape, one page wide (one page in all for a list that fits), centred, the column headings on
// every page. With a header, the school's details sit above the table: centred over it (logo,
// name, address, phone, the report's name, the date), or logo top-left with the details beside it.
const NUMBER_TEXT = /^-?(0|[1-9]\d{0,8})(\.\d+)?$/;

async function buildReportWorkbook({ spec, values }) {
  const ExcelJS = require("exceljs");
  const { reportTitle, title, columns, header } = spec;
  // The row limits (utils/reportBuilder.js) keep real exports well under this; it stops a
  // freak request from asking the thread for more memory than it has.
  if (values.length * Math.max(columns.length, 1) > 3000000) throw Object.assign(new Error("That report is too big for one Excel file. Add a filter or download it as CSV."), { status: 413 });
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(String(reportTitle || "Report").replace(/[\\/?*[\]:]/g, " ").slice(0, 31), { views: [{ showGridLines: false }] });

  // A text column whose values are all short plain numbers (a grade "9", an ID "1641") is stored as
  // numbers, so Excel doesn't flag "number stored as text". Leading zeros and long numbers (phones)
  // stay text.
  const numeric = columns.map((column, index) => {
    if (["number", "money"].includes(column.type)) return true;
    if (column.type === "link") return false;
    let seen = false;
    for (const record of values) {
      const value = record[index];
      if (value === null || value === undefined || value === "") continue;
      if (typeof value === "number") { seen = true; continue; }
      if (typeof value !== "string" || !NUMBER_TEXT.test(value.trim())) return false;
      seen = true;
    }
    return seen;
  });
  const cellValue = (value, index) => {
    if (value === null || value === undefined || value === "") return null;
    if (numeric[index] && typeof value === "string" && NUMBER_TEXT.test(value.trim())) return Number(value);
    // Text that looks like a formula is stored as plain text.
    return typeof value === "string" && /^[\s]*[=+\-@]/.test(value) ? `'${value}` : value;
  };
  const centred = (index) => numeric[index] || columns[index].align === "center";

  // Widths from the contents: a heading wraps over up to three lines rather than widening a column
  // of short numbers.
  const widths = columns.map((column, index) => {
    let longest = 0;
    const sample = values.length > 2000 ? values.slice(0, 2000) : values;
    sample.forEach((record) => {
      const value = record[index];
      const text = column.type === "link" ? "Open in Managira" : value === null || value === undefined ? "" : String(value);
      longest = Math.max(longest, text.length);
    });
    const headingWord = Math.max(...String(column.label).split(/\s+/).map((word) => word.length), 0);
    const min = centred(index) ? 6 : 10;
    // Letters are wider than digits: text gets a little more room so a name stays on one line.
    const room = centred(index) ? longest + 2 : Math.ceil(longest * 1.15) + 3;
    return Math.min(Math.max(room, headingWord + 2, min), 46);
  });
  sheet.columns = columns.map((column, index) => ({ key: column.key, width: widths[index] }));

  const thin = { style: "thin", color: { argb: "FFCBD5E1" } };
  const box = { top: thin, left: thin, bottom: thin, right: thin };
  let headerRow = 1;
  if (header) {
    const logo = header.logo ? { ...header.logo, buffer: Buffer.from(header.logo.buffer) } : null;
    const lines = [
      header.orgName && { text: header.orgName, font: { bold: true, size: 16 }, height: 24 },
      header.address && { text: header.address, font: { size: 10, color: { argb: "FF4B5563" } }, height: 15 },
      header.phone && { text: header.phone, font: { size: 10, color: { argb: "FF4B5563" } }, height: 15 },
      { text: title, font: { bold: true, size: 13 }, height: 20 },
      header.date && { text: `Generated ${header.date}`, font: { size: 9, color: { argb: "FF6B7280" } }, height: 14 },
    ].filter(Boolean);
    const centered = header.align === "center";
    const logoHeight = 60;
    const logoWidth = logo ? Math.round((logo.width / logo.height) * logoHeight) : 0;
    let firstTextRow = 1;
    if (logo) {
      const imageId = workbook.addImage({ buffer: logo.buffer, extension: logo.extension });
      if (centered) {
        // Logo above the text, in the middle of the table's width (Excel's column unit is ~7px).
        const pixels = widths.map((width) => width * 7 + 5);
        let x = Math.max(pixels.reduce((sum, width) => sum + width, 0) / 2 - logoWidth / 2, 0);
        let col = 0;
        while (col < pixels.length - 1 && x > pixels[col]) { x -= pixels[col]; col += 1; }
        sheet.addImage(imageId, { tl: { col: col + x / pixels[col], row: 0.1 }, ext: { width: logoWidth, height: logoHeight }, editAs: "oneCell" });
        sheet.getRow(1).height = 50;
        firstTextRow = 2;
      } else {
        sheet.getColumn(1).width = Math.max(sheet.getColumn(1).width || 10, Math.ceil(logoWidth / 7) + 2);
        sheet.addImage(imageId, { tl: { col: 0.15, row: 0.15 }, ext: { width: logoWidth, height: logoHeight }, editAs: "oneCell" });
      }
    }
    const textColumn = logo && !centered ? 2 : 1;
    lines.forEach((line, index) => {
      const rowNumber = firstTextRow + index;
      const row = sheet.getRow(rowNumber);
      if (centered && columns.length > 1) sheet.mergeCells(rowNumber, 1, rowNumber, columns.length);
      const cell = row.getCell(textColumn);
      cell.value = line.text;
      cell.font = line.font;
      cell.alignment = { horizontal: centered ? "center" : "left", vertical: "middle" };
      row.height = line.height;
    });
    headerRow = centered
      ? firstTextRow + lines.length + 1
      : Math.max(lines.length, logo ? 4 : 0) + 2;
  }

  // Column headings: bold on a light band, centred, wrapping.
  const head = sheet.getRow(headerRow);
  let headingLines = 1;
  columns.forEach((column, index) => {
    const cell = head.getCell(index + 1);
    cell.value = column.label;
    cell.font = { bold: true, size: 10 };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1F5F9" } };
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    cell.border = box;
    headingLines = Math.max(headingLines, Math.ceil(String(column.label).length / Math.max(widths[index] - 1, 1)));
  });
  head.height = Math.min(headingLines, 4) * 13 + 6;

  values.forEach((record, rowIndex) => {
    const row = sheet.getRow(headerRow + 1 + rowIndex);
    columns.forEach((column, index) => {
      const cell = row.getCell(index + 1);
      const value = record[index];
      if (column.type === "link") {
        // A clickable "Open in Managira" in the sheet.
        if (value) {
          cell.value = { text: "Open in Managira", hyperlink: value };
          cell.font = { color: { argb: "FF0F766E" }, underline: true };
        }
      } else {
        cell.value = cellValue(value, index);
      }
      cell.border = box;
      cell.alignment = { horizontal: centred(index) ? "center" : "left", vertical: "middle", wrapText: !centred(index) };
      if (column.type === "money") cell.numFmt = "#,##0.00";
      if (rowIndex % 2 === 1) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF8FAFC" } };
    });
  });

  columns.forEach((column, index) => {
    if (column.type === "money") sheet.getColumn(index + 1).numFmt = "#,##0.00";
  });

  // Printing: landscape A4, narrow margins, centred, one page wide; a list short enough for one page
  // fits on one page, a longer one runs down several with the headings repeated.
  const lastRow = headerRow + values.length;
  sheet.pageSetup = {
    paperSize: 9,
    orientation: columns.length > 6 ? "landscape" : "portrait",
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: values.length <= 45 ? 1 : 0,
    horizontalCentered: true,
    margins: { left: 0.3, right: 0.3, top: 0.4, bottom: 0.4, header: 0.2, footer: 0.2 },
    printArea: `A1:${sheet.getColumn(columns.length).letter}${Math.max(lastRow, headerRow)}`,
    printTitlesRow: `${headerRow}:${headerRow}`,
  };
  sheet.headerFooter = { oddFooter: "&L&8&A&R&8Page &P of &N" };
  sheet.views = [{ state: "frozen", ySplit: headerRow, showGridLines: false }];
  // Filters belong to a data sheet; a sheet with the school's header is made to be printed.
  if (!header) sheet.autoFilter = { from: { row: headerRow, column: 1 }, to: { row: headerRow, column: columns.length } };
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

// ---- Reading a workbook ----
// Every sheet's non-empty rows as { rowNumber, values }, where values is ExcelJS's row.values
// (index 0 is empty). Takes { buffer } or { path }.
async function readSheetRows({ buffer, path }) {
  const ExcelJS = require("exceljs");
  const workbook = new ExcelJS.Workbook();
  if (buffer) await workbook.xlsx.load(Buffer.from(buffer));
  else if (path) await workbook.xlsx.readFile(path);
  else throw new Error("File data not accessible");
  return workbook.worksheets.map((sheet) => {
    const rows = [];
    sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => { rows.push({ rowNumber, values: row.values }); });
    return { name: sheet.name, rows };
  });
}

// ---- Documents: bring an .xlsx in as an editable sheet (values, merges, fonts, fills, borders, widths) ----
function argbToHex(argb) {
  if (!argb || typeof argb !== "string") return "";
  const hex = argb.length === 8 ? argb.slice(2) : argb;
  return /^[0-9a-f]{6}$/i.test(hex) ? "#" + hex.toLowerCase() : "";
}
function parseCell(id) {
  const m = String(id).match(/^([A-Z]+)(\d+)$/);
  if (!m) return null;
  let c = 0;
  for (const ch of m[1]) c = c * 26 + (ch.charCodeAt(0) - 64);
  return { r: Number(m[2]) - 1, c: c - 1 };
}
const colLabel = (n) => { let s = ""; while (n >= 0) { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; } return s; };

async function importSheet({ buffer }) {
  const ExcelJS = require("exceljs");
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(buffer));
  const ws = wb.worksheets.find((w) => w.state !== "hidden") || wb.worksheets[0];
  if (!ws) throw Object.assign(new Error("This file has no sheets."), { status: 400 });
  const maxRows = Math.min(ws.rowCount || 0, 600), maxCols = Math.min(ws.columnCount || 0, 80);
  const cells = {}, styles = {}, colWidths = {}, merges = [];
  for (let r = 1; r <= maxRows; r++) {
    const row = ws.getRow(r);
    for (let c = 1; c <= maxCols; c++) {
      const cell = row.getCell(c);
      const id = colLabel(c - 1) + r;
      let v = cell.value;
      if (v && typeof v === "object") {
        if (v.richText) v = v.richText.map((t) => t.text).join("");
        else if (v.formula || v.sharedFormula) v = v.result !== undefined && v.result !== null ? v.result : "";
        else if (v.text) v = v.text;
        else if (v instanceof Date) v = v.toISOString().slice(0, 10);
        else if (v.hyperlink) v = v.text || v.hyperlink;
        else v = "";
      }
      if (v !== null && v !== undefined && v !== "") cells[id] = String(v);
      const st = {};
      const f = cell.font || {};
      if (f.bold) st.b = 1;
      if (f.italic) st.i = 1;
      if (f.underline) st.u = 1;
      if (f.size && Math.round(f.size) !== 11) st.fs = Math.round(f.size * 1.33);
      const color = argbToHex(f.color && f.color.argb);
      if (color && color !== "#000000") st.color = color;
      const fill = cell.fill || {};
      const bg = fill.type === "pattern" && fill.pattern !== "none" ? argbToHex(fill.fgColor && fill.fgColor.argb) : "";
      if (bg && bg !== "#ffffff") st.bg = bg;
      const al = cell.alignment && cell.alignment.horizontal;
      if (al === "center" || al === "centerContinuous") st.align = "center";
      else if (al === "right") st.align = "right";
      const b = cell.border || {};
      const bd = (b.top && b.top.style ? "t" : "") + (b.bottom && b.bottom.style ? "b" : "") + (b.left && b.left.style ? "l" : "") + (b.right && b.right.style ? "r" : "");
      if (bd) st.bd = bd;
      if (Object.keys(st).length) styles[id] = st;
    }
  }
  for (let c = 1; c <= maxCols; c++) {
    const w = ws.getColumn(c).width;
    if (w) colWidths[c - 1] = Math.max(30, Math.min(600, Math.round(w * 7 + 5)));
  }
  const rangeList = (ws.model && ws.model.merges) || [];
  rangeList.forEach((ref) => {
    const [a, b] = String(ref).split(":");
    const p = parseCell(a), q = parseCell(b || a);
    if (p && q && p.r < maxRows && p.c < maxCols) merges.push({ r: p.r, c: p.c, rs: q.r - p.r + 1, cs: q.c - p.c + 1 });
  });
  return { cells, styles, colWidths, merges, rowCount: Math.max(maxRows + 5, 20), colCount: Math.max(maxCols, 10), name: ws.name };
}

module.exports = { buildReportWorkbook, readSheetRows, importSheet };
