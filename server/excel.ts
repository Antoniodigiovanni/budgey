import * as XLSX from "xlsx";
import { InputError } from "./domain.js";

const SSF =
  XLSX.SSF ?? (XLSX as unknown as { default?: typeof XLSX }).default?.SSF;

const HEADER_KEYWORD_RE =
  /data_valuta|data_operazione|entrate|uscite|descrizione|moneymap|stato|date|amount|debit|credit|payee|description|importo|movimento|valuta/i;

function formatCell(cell: XLSX.CellObject | undefined): string {
  if (!cell || cell.t === "z") return "";
  if (cell.t === "n" && typeof cell.v === "number") {
    if (cell.z && SSF?.is_date?.(String(cell.z))) {
      const d = SSF.parse_date_code(cell.v);
      if (d && d.y >= 1900 && d.y <= 2200) {
        return `${String(d.y).padStart(4, "0")}-${String(d.m).padStart(2, "0")}-${String(d.d).padStart(2, "0")}`;
      }
    }
    if (Number.isInteger(cell.v)) return String(cell.v);
    return Number(cell.v).toFixed(2);
  }
  if (cell.t === "d" && cell.v instanceof Date) {
    return `${cell.v.getUTCFullYear()}-${String(cell.v.getUTCMonth() + 1).padStart(2, "0")}-${String(cell.v.getUTCDate()).padStart(2, "0")}`;
  }
  return String(cell.w ?? cell.v ?? "").trim();
}

function csvEscape(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function findHeaderRow(rows: string[][]): number {
  let bestIdx = -1;
  let bestScore = 0;
  const limit = Math.min(rows.length, 50);

  for (let i = 0; i < limit; i++) {
    const cells = rows[i].map((c) => c.trim()).filter(Boolean);
    if (cells.length < 3) continue;
    const unique = new Set(cells);
    const hits = [...unique].filter(
      (c) => c.length <= 40 && HEADER_KEYWORD_RE.test(c),
    ).length;
    if (hits > bestScore) {
      bestScore = hits;
      bestIdx = i;
    }
  }

  if (bestScore >= 2 && bestIdx >= 0) return bestIdx;
  const firstWide = rows.findIndex(
    (r) => r.filter((c) => c.trim() !== "").length >= 3,
  );
  return firstWide >= 0 ? firstWide : 0;
}

export function extractSpreadsheet(base64Input: string) {
  const cleanB64 = base64Input.replace(/^data:[^;]+;base64,/, "").trim();
  const buf = Buffer.from(cleanB64, "base64");
  if (!buf.length) throw new InputError("Spreadsheet file is empty");
  if (buf.length > 6 * 1024 * 1024) {
    throw new InputError("Spreadsheet file is too large (max 6 MB)");
  }

  let wb: XLSX.WorkBook;
  try {
    wb = XLSX.read(buf, { type: "buffer", cellDates: false, cellNF: true });
  } catch {
    throw new InputError("Could not read Excel file (.xlsx or .xls)");
  }

  const sheetName = wb.SheetNames[0];
  if (!sheetName) throw new InputError("Spreadsheet contains no sheets");
  const sheet = wb.Sheets[sheetName];
  const ref = sheet?.["!ref"];
  if (!ref) throw new InputError("Spreadsheet sheet is empty");

  const range = XLSX.utils.decode_range(ref);
  const maxRow = Math.min(range.e.r, range.s.r + 5100);
  const maxCol = Math.min(range.e.c, range.s.c + 50);

  const grid: string[][] = [];
  for (let r = range.s.r; r <= maxRow; r++) {
    const row: string[] = [];
    for (let c = range.s.c; c <= maxCol; c++) {
      const addr = XLSX.utils.encode_cell({ r, c });
      row.push(formatCell(sheet[addr] as XLSX.CellObject | undefined));
    }
    grid.push(row);
  }

  const headerIdx = findHeaderRow(grid);
  const rawHeaderRow = grid[headerIdx] || [];
  const colIndices: number[] = [];
  const seen = new Map<string, number>();
  const headers: string[] = [];

  for (let c = 0; c < rawHeaderRow.length; c++) {
    const raw = rawHeaderRow[c].trim();
    if (!raw) continue;
    const count = (seen.get(raw) || 0) + 1;
    seen.set(raw, count);
    headers.push(count === 1 ? raw : `${raw} (${count})`);
    colIndices.push(c);
  }

  if (headers.length < 2) {
    throw new InputError("Could not locate header columns in spreadsheet");
  }

  const dataRows: string[][] = [];
  for (let r = headerIdx + 1; r < grid.length; r++) {
    const projected = colIndices.map((c) => grid[r][c] || "");
    if (projected.some((v) => v.trim() !== "")) {
      dataRows.push(projected);
    }
  }

  if (!dataRows.length) {
    throw new InputError("Spreadsheet contains no data rows after headers");
  }
  if (dataRows.length > 5000) {
    throw new InputError("Maximum 5,000 rows per import");
  }

  // Detect date format and decimal separator from extracted cells
  let isoDates = 0;
  let dmyDates = 0;
  let dotDecimals = 0;
  let commaDecimals = 0;
  for (const row of dataRows.slice(0, 30)) {
    for (const cell of row) {
      const s = cell.trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) isoDates++;
      else if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(s)) dmyDates++;
      if (/^-?\d+\.\d{1,2}$/.test(s)) dotDecimals++;
      else if (/^-?\d+,\d{1,2}$/.test(s)) commaDecimals++;
    }
  }

  const detectedDateFormat: "YYYY-MM-DD" | "DD/MM/YYYY" =
    dmyDates > isoDates ? "DD/MM/YYYY" : "YYYY-MM-DD";
  const detectedDecimal: "." | "," = commaDecimals > dotDecimals ? "," : ".";

  const csv = [headers, ...dataRows]
    .map((row) => row.map(csvEscape).join(","))
    .join("\n");

  return {
    sheetName,
    skippedRows: headerIdx,
    headers,
    sampleRows: dataRows.slice(0, 3),
    csv,
    detectedDateFormat,
    detectedDecimal,
  };
}
