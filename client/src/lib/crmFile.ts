import { inspectXlsxZip } from "@shared/xlsxSafety";
import { parseRecipientCsv } from "@shared/recipients";

export async function crmFile(buffer: ArrayBuffer) {
  if (buffer.byteLength > 5 * 1024 * 1024) throw Error("Лимит файла — 5 МБ");
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) {
    const { readXls } = await import("./xls");
    return readXls(buffer);
  }
  if (bytes[0] === 80 && bytes[1] === 75) {
    inspectXlsxZip(buffer);
    const excel = await import("exceljs");
    const book = new excel.Workbook();
    await book.xlsx.load(buffer as never);
    return book.worksheets
      .filter(s => s.state === "visible" && s.actualRowCount)
      .map(s => {
        if (s.rowCount > 20000 || s.columnCount > 64)
          throw Error("Максимум 20 000 строк и 64 столбца");
        const rows: string[][] = [];
        s.eachRow(row => {
          const cells: string[] = [];
          row.eachCell({ includeEmpty: true }, cell => {
            const v = cell.value;
            if (v instanceof Date) cells.push(v.toISOString().slice(0, 10));
            else if (v === null || typeof v !== "object")
              cells.push(String(v ?? ""));
            else if ("richText" in v || "hyperlink" in v) cells.push(cell.text);
            else
              throw Error(
                "Формулы и ошибки Excel не импортируются. Сохраните значения."
              );
          });
          rows.push(cells);
        });
        return { name: s.name, rows };
      });
  }
  let text: string;
  try {
    text = new TextDecoder(
      bytes[0] === 255 && bytes[1] === 254 ? "utf-16le" : "utf-8",
      { fatal: true }
    ).decode(bytes);
  } catch {
    text = new TextDecoder("windows-1251").decode(bytes);
  }
  if (text.includes("\0")) throw Error("Неподдерживаемый двоичный файл");
  return [{ name: "Текст", rows: parseRecipientCsv(text) }];
}
