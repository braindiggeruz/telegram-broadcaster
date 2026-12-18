// Local editorial preview only. No transport, recipient identifiers, model or raw message input.
const services = {
  target: [
    "таргетированная реклама",
    "target reklama",
    "targetirovannaya-reklama-tashkent",
    "instagram-target-yoqish",
  ],
  website: [
    "разработка сайта",
    "sayt yaratish",
    "razrabotka-saytov-tashkent",
    "sayt-yaratish",
  ],
  telegram: [
    "разработка Telegram-бота",
    "Telegram-bot yaratish",
    "razrabotka-telegram-bota-tashkent",
    "telegram-bot-biznes-uchun",
  ],
  automation: [
    "AI-автоматизация",
    "AI yordamida avtomatlashtirish",
    "avtomatizatsiya-biznesa",
    "biznesni-avtomatlashtirish",
  ],
  digital: [
    "цифровой маркетинг",
    "raqamli marketing",
    "digital-marketing-tashkent",
    "marketing-agentligi",
  ],
} as const;
// Published service scopes only. Price, dates and client results require separate confirmation.
const openings = {
  target: [
    "Нужны заявки из Instagram? Разделим в смете настройку рекламы и бюджет на показы. Что продвигаете?",
    "Instagram orqali murojaatlar olmoqchimisiz? Reklamani sozlash xarajati va reklama budjetini alohida hisoblaymiz. Nimani reklama qilmoqchisiz?",
  ],
  website: [
    "Для одной услуги часто хватает лендинга. Для каталога подойдёт сайт с разделами. Что клиенту нужно сделать на сайте?",
    "Bitta xizmat uchun bir sahifali sayt yetarli bo‘lishi mumkin. Katalog uchun esa bo‘limlar kerak. Mijoz saytda nima qilishi kerak?",
  ],
  telegram: [
    "Бот может записать клиента или принять заявку и передать её менеджеру. Какой сценарий показать первым?",
    "Bot mijozni qabulga yozishi yoki arizani menejerga yuborishi mumkin. Qaysi jarayonni avval ko‘rsatib beraylik?",
  ],
  automation: [
    "Команда отвечает на одни и те же вопросы? AI-бот может отвечать по вашим материалам и передавать заявки менеджеру. Какой вопрос задают чаще всего?",
    "Bir xil savollar ko‘p takrorlanadimi? AI-bot siz bergan ma’lumotlar asosida javob berib, arizalarni menejerga uzatishi mumkin. Eng ko‘p qaysi savolni berishadi?",
  ],
  digital: [
    "Клики есть, а заявок мало? Разберём путь от объявления до формы. С какого канала начнём?",
    "Reklamani bosishadi, lekin arizalar kammi? E’londan ariza shakligacha bo‘lgan yo‘lni tahlil qilamiz. Qaysi kanaldan boshlaylik?",
  ],
} as const;
const stages = {
  intro: [
    "Можно кратко рассказать, с чего начать?",
    "Nimadan boshlash kerakligini qisqacha aytib beraylikmi?",
  ],
  interest: [
    "Что важнее: больше обращений или меньше ручной работы?",
    "Siz uchun ko‘proq murojaat olish muhimmi yoki qo‘l mehnatini kamaytirishmi?",
  ],
  offer: [
    "Подготовим предложение по вашей задаче. Что нужно включить в расчёт?",
    "Vazifangizga mos taklif tayyorlaymiz. Hisob-kitobga nimalarni kiritaylik?",
  ],
  followup: [
    "Хотите продолжить обсуждение или пока отложим вопрос?",
    "Masala hali ham dolzarbmi? Aks holda boshqa eslatmaymiz.",
  ],
  return: [
    "Появились новые задачи, которые стоит обсудить?",
    "Muhokama qilishga arziydigan yangi vazifalar bormi?",
  ],
  consult: [
    "Хотите обсудить задачу на консультации?",
    "Vazifani maslahatlashuvda muhokama qilamizmi?",
  ],
  handoff: [
    "Можно передать ваш вопрос менеджеру GPTBot.uz?",
    "Savolingizni GPTBot.uz menejeriga yuborsak bo‘ladimi?",
  ],
} as const;
export type Brief = {
  service: keyof typeof services;
  locale: "ru" | "uz";
  stage: keyof typeof stages;
  variant: "a" | "b";
  permission: "documented_marketing" | "missing" | "revoked";
  suppressed: boolean;
  frequencyClear: boolean;
  previous:
    | "none"
    | "interest"
    | "requested_offer"
    | "followup_agreed"
    | "client"
    | "refused";
};

export function campaignPreview(b: Brief) {
  if (
    !b ||
    b.permission !== "documented_marketing" ||
    b.suppressed !== false ||
    b.frequencyClear !== true ||
    !Object.hasOwn(services, b.service) ||
    !Object.hasOwn(stages, b.stage) ||
    !["ru", "uz"].includes(b.locale) ||
    !["a", "b"].includes(b.variant)
  )
    return null;
  const prior: Record<Brief["stage"], readonly string[]> = {
    intro: ["none"],
    interest: ["interest"],
    offer: ["requested_offer"],
    followup: ["followup_agreed"],
    return: ["client"],
    consult: ["interest", "requested_offer"],
    handoff: ["interest", "requested_offer"],
  };
  if (!prior[b.stage].includes(b.previous)) return null;
  const lang = b.locale === "ru" ? 0 : 1;
  const service = services[b.service];
  const url = new URL(`https://gptbot.uz/${b.locale}/${service[lang + 2]}/`);
  url.search = new URLSearchParams({
    utm_source: "tgsender",
    utm_medium: "messaging",
    utm_campaign: `v1_${b.service}_${b.stage}`,
    utm_content: `${b.locale}_${b.variant}`,
  }).toString();
  const intro = lang === 0 ? "Реклама GPTBot.uz" : "GPTBot.uz reklamasi";
  const stop = lang === 0 ? "Отписаться: /stop" : "Obunani bekor qilish: /stop";
  const subject = `${intro}: ${service[lang]}.`;
  const question =
    b.stage === "intro" ? openings[b.service][lang] : stages[b.stage][lang];
  const body =
    b.variant === "a"
      ? `${subject} ${question}\n${url}`
      : `${subject}\n${url}\n${question}`;
  return { text: `${body}\n${stop}`, url: url.toString(), previewOnly: true };
}
