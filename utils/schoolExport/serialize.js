"use strict";
// How one database value is written, once, for every format (docs/SCHOOL_EXPORT.md):
//   timestamps  ISO-8601 in UTC with a Z ("2026-12-04T09:30:00.000000Z"); a column without a zone is
//               written as stored, without a Z, and the manifest says so;
//   dates       YYYY-MM-DD; times HH:MM:SS;
//   numbers     whole numbers (smallint, integer) and floats as JSON numbers; bigint and numeric as
//               exact decimal TEXT ("85.50"), never rounded by a float;
//   booleans    true / false; NULL is null in JSON and an empty cell in CSV;
//   json, arrays  JSON, written as JSON (a JSON text in a CSV cell);
//   bytea       base64 text.
// CSV follows RFC 4180 (CRLF, a quote when a cell holds a comma, a quote or a line break), UTF-8 with
// an optional byte order mark for Excel, and text cells that begin with = + - @ (or a tab or return)
// get a leading apostrophe so a spreadsheet never runs them. JSON is never changed that way.

const UTC_STAMP = `'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`;
const LOCAL_STAMP = `'YYYY-MM-DD"T"HH24:MI:SS.US'`;

// { kind, sql } for a column: the SELECT expression gives a value of the kind below.
//   bool, int (a JS number), float (text), decimal (text), text, json (JSON text), time (text)
function columnPlan(name, type) {
  const quoted = `t."${String(name).replace(/"/g, '""')}"`;
  const base = String(type).replace(/\(.*?\)/g, "").trim();
  if (base.endsWith("[]")) return { kind: "json", sql: `to_jsonb(${quoted})::text` };
  if (base === "jsonb" || base === "json") return { kind: "json", sql: `${quoted}::text` };
  if (base === "boolean") return { kind: "bool", sql: quoted };
  if (base === "smallint" || base === "integer") return { kind: "int", sql: quoted };
  if (base === "real" || base === "double precision") return { kind: "float", sql: `${quoted}::text` };
  if (base === "bigint" || base === "numeric") return { kind: "decimal", sql: `${quoted}::text` };
  if (base === "timestamp with time zone") return { kind: "time", sql: `to_char(${quoted} AT TIME ZONE 'UTC', ${UTC_STAMP})` };
  if (base === "timestamp without time zone") return { kind: "time", sql: `to_char(${quoted}, ${LOCAL_STAMP})` };
  if (base === "date") return { kind: "time", sql: `to_char(${quoted}, 'YYYY-MM-DD')` };
  if (base === "time without time zone" || base === "time with time zone") return { kind: "time", sql: `${quoted}::text` };
  if (base === "bytea") return { kind: "text", sql: `encode(${quoted}, 'base64')` };
  return { kind: "text", sql: `${quoted}::text` };
}

const JSON_TYPE = { bool: "boolean", int: "number", float: "number", decimal: "string (exact decimal)", text: "string", json: "json", time: "string (ISO 8601)" };

const FLOAT = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/;
function jsonValue(kind, value) {
  if (value === null || value === undefined) return "null";
  if (kind === "json") return value === "" ? "null" : value;
  if (kind === "bool") return value ? "true" : "false";
  if (kind === "int") return String(value);
  if (kind === "float") return FLOAT.test(value) ? value : JSON.stringify(value);
  return JSON.stringify(String(value));
}

function csvCell(kind, value) {
  if (value === null || value === undefined) return "";
  let text = kind === "bool" ? (value ? "true" : "false") : String(value);
  if ((kind === "text") && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]|^\s|\s$/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

// A writer for one table: head() before the rows, rows(list) for each batch, tail() after.
function tableWriter(format, columns, { bom = true } = {}) {
  const kinds = columns.map((column) => column.kind);
  const keys = columns.map((column) => `${JSON.stringify(column.name)}:`);
  let first = true;
  if (format === "csv") {
    return {
      extension: "csv",
      head: () => `${bom ? "﻿" : ""}${columns.map((column) => csvCell("header", column.name)).join(",")}\r\n`,
      rows: (list) => list.map((row) => `${row.map((value, i) => csvCell(kinds[i], value)).join(",")}\r\n`).join(""),
      tail: () => "",
    };
  }
  const object = (row) => `{${row.map((value, i) => `${keys[i]}${jsonValue(kinds[i], value)}`).join(",")}}`;
  if (format === "ndjson") {
    return { extension: "ndjson", head: () => "", rows: (list) => list.map((row) => `${object(row)}\n`).join(""), tail: () => "" };
  }
  return {
    extension: "json",
    head: () => "[",
    rows: (list) => {
      let out = "";
      for (const row of list) { out += `${first ? "\n" : ",\n"}${object(row)}`; first = false; }
      return out;
    },
    tail: () => (first ? "]\n" : "\n]\n"),
  };
}

module.exports = { columnPlan, tableWriter, csvCell, jsonValue, JSON_TYPE };
