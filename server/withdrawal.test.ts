import { expect, it } from "vitest";
import { isWithdrawal } from "./withdrawal";

it.each([
  "/stop",
  "/unsubscribe",
  "СТОП!",
  " Не   пишите мне больше… ",
  "Menga yozmang.",
  "Obunani bekor qilish",
  "Больше не пишите",
  "отпишите меня",
  "Bezovta qilmang!",
  "Пожалуйста, больше не пишите!",
  "Iltimos, menga boshqa yozmang.",
  "Обунани бекор қилинг",
  "Не пишите, пожалуйста",
  "STOP 🛑",
  "/stop пожалуйста",
])("classifies withdrawal: %s", text =>
  expect(isWithdrawal(text)).toBe(true)
);
it.each([
  "не останавливайте",
  "stop price?",
  "Do not stop",
  "О чём пишете?",
  "подробнее",
  "ariza qoldirish",
  "",
])("avoids substring matches: %s", text =>
  expect(isWithdrawal(text)).toBe(false)
);
