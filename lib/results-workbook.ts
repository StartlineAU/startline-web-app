import { parseResultsTable, type ImportCell, type ParsedResultsTable } from "@/lib/results-import";

export type ResultsWorkbookSheet = {
  name: string;
  table: ParsedResultsTable;
};

export async function readResultsWorkbook(file: File): Promise<ResultsWorkbookSheet[]> {
  const { default: readXlsxFile } = await import("read-excel-file/browser");
  const sheets = await readXlsxFile(file);
  return sheets.map((sheet) => ({
    name: sheet.sheet,
    table: parseResultsTable(sheet.data as ImportCell[][]),
  }));
}
