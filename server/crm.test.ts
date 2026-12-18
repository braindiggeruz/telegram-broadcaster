import { it, expect } from "vitest";
import { Workbook } from "exceljs";
import { readFile } from "node:fs/promises";
import {
  infer,
  normalize,
  preview,
  renderCopy,
  trackedLink,
  mergeContact,
} from "../shared/crm";
import { parseRecipientCsv } from "../shared/recipients";
import { crmFile } from "../client/src/lib/crmFile";

const local = 9 * 10 ** 8;
const syntheticPhone = ["+998", String(local)].join(" ");
const syntheticHandle = "Synthetic" + "CRM";

it.each([100, 1000, 10000])(
  "normalizes %i unique rows and suppresses duplicate opt-ins",
  n => {
    const rows = parseRecipientCsv(
      "Имя;Телефон;Язык;Согласие\n" +
        Array.from({ length: n }, (_, i) => `Oʻzbek;${local + i};UZ;`).join(
          "\n"
        ) +
        `\nТест;${syntheticPhone};RU;нет\nТест;${local};RU;да`
    );
    const { mapping, header } = infer(rows);
    const result = preview(rows, mapping, header);
    expect(result.errors).toEqual([]);
    expect(result.contacts).toHaveLength(n);
    expect(result.duplicates).toBe(2);
    expect(result.contacts[0].consent).toBe("revoked");
    expect(result.contacts[1].consent).toBeUndefined();
  }
);
it("round trips a real XLSX, ignores nothing ambiguous", async () => {
  const w = new Workbook(),
    s = w.addWorksheet("База");
  s.addRows([
    ["Имя", "Telegram username", "Telegram ID"],
    ["Мок", `https://t.me/${syntheticHandle}`, 123],
    ["Нет", "", "-1"],
  ]);
  const data = await w.xlsx.writeBuffer();
  const [sheet] = await crmFile(Uint8Array.from(new Uint8Array(data)).buffer);
  const test = preview(sheet.rows, infer(sheet.rows).mapping, true);
  expect(test.contacts[0]).toMatchObject({
    username: "@" + syntheticHandle.toLowerCase(),
    telegram_id: "123",
  });
  expect(test.errors).toHaveLength(1);
  s.getCell("A2").value = { formula: "1+1" };
  await expect(
    crmFile(Uint8Array.from(new Uint8Array(await w.xlsx.writeBuffer())).buffer)
  ).rejects.toThrow();
});
it("accepts TXT, validates IDs, handles missing fields and RU/UZ safely", async () => {
  const [{ rows }] = await crmFile(
    new TextEncoder().encode(`@${syntheticHandle}\n${syntheticPhone}`)
      .buffer as ArrayBuffer
  );
  expect(preview(rows, infer(rows).mapping, false).contacts).toHaveLength(2);
  for (const p of [
    {},
    { phone: "998" },
    { telegram_id: "4503599627370496" },
    { username: "!bad" },
    { date: "31.02.2025", telegram_id: "4" },
  ])
    expect(() => normalize(p)).toThrow();
  expect(() =>
    mergeContact({ telegram_id: "1" }, { telegram_id: "2" })
  ).toThrow();
  expect(
    renderCopy("Salom {{first_name}}! {{company}} {{service}} {{language}}", {
      language: "UZ",
    })
  ).toContain("Salom! UZ");
  expect(() => trackedLink("https://gptbot.uz.invalid", "test")).toThrow();
  expect(trackedLink("https://gptbot.uz/ru/", "test")).toContain(
    "utm_source=telegram"
  );
});
if (process.env.CRM_FIXTURE_XLS)
  it("reads isolated synthetic Excel 97-2003 workbook", async () => {
    const file = await readFile(process.env.CRM_FIXTURE_XLS!);
    const [sheet] = await crmFile(Uint8Array.from(file).buffer);
    expect(sheet.rows[1]).toEqual(["Тест", "900000000"]);
  });
