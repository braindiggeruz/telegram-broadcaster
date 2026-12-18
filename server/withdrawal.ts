// Whole-message matches only. This can only withdraw, never grant permission.
const withdrawals = new Set([
  "/stop",
  "/unsubscribe",
  "stop",
  "unsubscribe",
  "please stop",
  "стоп",
  "отписаться",
  "отписка",
  "отпишите",
  "отпишите меня",
  "не пишите",
  "не пишите мне",
  "не пишите больше",
  "не пишите мне больше",
  "больше не пишите",
  "больше мне не пишите",
  "не присылайте рекламу",
  "не беспокойте",
  "не беспокойте меня",
  "не интересно",
  "неинтересно",
  "нет спасибо",
  "yozmang",
  "menga yozmang",
  "boshqa yozmang",
  "menga boshqa yozmang",
  "bezovta qilmang",
  "obunani bekor qilish",
  "obunani bekor qiling",
  "obunadan chiqish",
  "to'xtating",
  "kerak emas",
  "yo'q rahmat",
  "ёзманг",
  "менга ёзманг",
  "безовта қилманг",
  "обунани бекор қилинг",
  "обунадан чиқиш",
  "бошқа ёзманг",
  "мне больше не пишите",
  "уберите меня из рассылки",
  "reklama yubormang",
]);

export function isWithdrawal(text: unknown): boolean {
  if (typeof text !== "string") return false;
  const phrase = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[’‘ʻʼ`]/gu, "'")
    .replace(/[.!?,;…🛑]+/gu, " ")
    .trim()
    .replace(/\s+/gu, " ");
  const polite = "(?:пожалуйста|iltimos|илтимос|please)";
  const plain = phrase
    .replace(new RegExp(`^${polite} `, "u"), "")
    .replace(new RegExp(` ${polite}$`, "u"), "");
  return (
    withdrawals.has(plain) || /^\/(?:stop|unsubscribe)(?:\s|$)/u.test(plain)
  );
}
