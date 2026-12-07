import assert from "node:assert/strict";
import { test } from "node:test";

import { fetchPasted, findCity, fromHh, looksPasted, parseVacancy, pasteUrl } from "../src/paste.js";

test("объявление из канала раскладывается по вопросам анкеты", () => {
  const got = parseVacancy(`🔥🔥 СРОЧНО!
Требуется официант в кафе «Зерно»
Зарплата: 12 000 тг за смену + чаевые
График: 2/2 с 10:00 до 22:00
Адрес: ул. Кабанбай батыра 15, Астана
Питание, развозка после 22:00.
Звонить: +7 701 123 45 67, @zerno_hr`);
  assert.equal(got.title, "Официант");
  assert.equal(got.company, "кафе «Зерно»");
  assert.equal(got.salary, "12 000 тг за смену + чаевые");
  assert.equal(got.schedule, "2/2 с 10:00 до 22:00");
  assert.equal(got.address, "ул. Кабанбай батыра 15, Астана");
  assert.equal(got.city, "astana");
  // В подробностях только то, что не разложено по полям, без телефонов и пустого «Звонить:»
  assert.equal(got.details, "Питание, развозка после 22:00.");
});

test("без подписей: должность первой строкой, деньги и график по виду", () => {
  const got = parseVacancy("Бариста\nКофейня в центре Алматы\n250 000 ₸ в месяц\n5/2, с 8 до 17");
  assert.deepEqual([got.title, got.salary, got.schedule, got.city], ["Бариста", "250 000 ₸ в месяц", "5/2, с 8 до 17", "almaty"]);
  assert.equal(got.company, undefined);
});

test("адрес в конце строки с должностью не теряется", () => {
  const v = parseVacancy("Требуется официант в кафе «Арман», Астана, ул. Кенесары 40. Зарплата 250 000 тг. График 2/2");
  assert.equal(v.title, "Официант");
  assert.equal(v.company, "кафе «Арман»");
  assert.equal(v.address, "ул. Кенесары 40");
  assert.equal(v.city, "astana");
  // С подписью «Адрес:» — как раньше, целиком
  assert.equal(parseVacancy("Требуется официант. Адрес: Астана, ул. Кенесары 40. Зарплата 250 000 тг.").address, "Астана, ул. Кенесары 40");
});

test("город словами, ссылки и что считать вставкой", () => {
  assert.equal(findCity("в Караганде"), "karaganda");
  assert.equal(findCity("Өскемен"), "ust-kamenogorsk");
  assert.equal(findCity("Москва"), null);
  assert.deepEqual(pasteUrl("https://almaty.hh.kz/vacancy/123456?from=share"), { kind: "hh", id: "123456" });
  assert.deepEqual(pasteUrl("смотрите t.me/rabota_almaty/31975"), { kind: "tg", channel: "rabota_almaty", post: "31975" });
  assert.deepEqual(pasteUrl("https://www.olx.kz/d/obyavlenie/x"), { kind: "other" });
  assert.equal(looksPasted("Официант"), false);
  assert.equal(looksPasted("https://hh.kz/vacancy/1"), true);
  assert.equal(looksPasted("Повар\nот 300 000\nАлматы"), true);
});

test("вакансия из API hh", () => {
  const got = fromHh({
    name: "Продавец-консультант", employer: { name: "ТОО Магнум" }, area: { name: "Алматы" },
    salary: { from: 250000, to: 300000, currency: "KZT" }, schedule: { name: "Сменный график" },
    address: { raw: "Алматы, проспект Абая, 10" }, description: "<p>Работа в зале.</p><ul><li>Питание</li></ul>",
  });
  assert.deepEqual(got, {
    title: "Продавец-консультант", company: "ТОО Магнум", salary: "250 000–300 000 ₸ в месяц", schedule: "Сменный график",
    address: "Алматы, проспект Абая, 10", city: "almaty", details: "Работа в зале.\n• Питание",
  });
});

test("длинная строка зарплаты обрезается в поле, но целиком остаётся в подробностях", () => {
  const long = "Зарплата: 300 000 ₸ в месяц, выплаты два раза в месяц, официальное оформление, бесплатное питание и развозка";
  const got = parseVacancy(`Повар\n${long}`);
  assert.ok(got.salary.length <= 80 && got.salary.endsWith("…"));
  assert.match(got.details, /бесплатное питание и развозка/);
});

test("город по тексту: и пять городов, которых раньше не было в боте", () => {
  assert.equal(findCity("Требуется продавец в Актау, 15 мкр"), "aktau");
  assert.equal(findCity("Ақтау қаласына сатушы керек"), "aktau");
  assert.equal(findCity("Повар в кафе, г. Кокшетау"), "kokshetau");
  assert.equal(findCity("Курьер, Тараз"), "taraz");
  assert.equal(findCity("Официант в Талдыкоргане"), "taldykorgan");
  assert.equal(findCity("Кассир, Кызылорда"), "kyzylorda");
  assert.equal(findCity("Кассир, Актобе"), "aktobe");
});

test("объявление одним абзацем: предложения и «…, оплата» раскладываются по полям, город не в зарплате", () => {
  assert.deepEqual(parseVacancy(
    "Требуется бариста в кофейню «Зерно», Астана. Зарплата 250 000 тг в месяц. График 2/2 с 8 до 20. Адрес: ул. Кенесары, 40. Обучим, питание."), {
    title: "Бариста", company: "кофейня «Зерно»", salary: "250 000 тг в месяц", schedule: "2/2 с 8 до 20", address: "ул. Кенесары, 40",
    city: "astana", details: "Обучим, питание.",
  });
  assert.deepEqual(parseVacancy("В кафе Арман требуется повар. Оплата 15000 за смену. Алматы, Абая 10"),
    { title: "Повар", company: "кафе Арман", salary: "15000 за смену", city: "almaty", details: "Алматы, Абая 10" });
  assert.deepEqual(parseVacancy("Нужен грузчик на склад, оплата ежедневно 12 000 тг, Алматы"),
    { title: "Грузчик на склад", salary: "ежедневно 12 000 тг", city: "almaty" });
  assert.deepEqual(parseVacancy("Требуется кассир в компанию «Арман» от 200 000 тг"),
    { title: "Кассир", company: "компания «Арман»", salary: "от 200 000 тг" });
  const shop = parseVacancy("СРОЧНО! В магазин «Small» требуются продавцы-кассиры, график 2/2, оплата 9 000 тг за смену. Караганда, ТЦ Сити Молл. Звоните +7 701 123 45 67");
  assert.deepEqual([shop.title, shop.company, shop.salary, shop.schedule, shop.city], ["Продавцы-кассиры", "магазин «Small»", "9 000 тг за смену", "2/2", "karaganda"]);
  assert.doesNotMatch(JSON.stringify(shop), /701/);
  // Пример из подсказки формы на сайте, на обоих языках
  assert.deepEqual(parseVacancy("Требуется повар в кафе «Арман», 15 000 ₸ за смену, Алматы, график 2/2"),
    { title: "Повар", company: "кафе «Арман»", salary: "15 000 ₸ за смену", schedule: "2/2", city: "almaty" });
  assert.deepEqual(parseVacancy("Аспаз керек, Алматы, 15000 тг"), { title: "Аспаз", salary: "15000 тг", city: "almaty" });
  const kk = parseVacancy("«Арман» кафесіне аспаз керек, ауысымына 15 000 ₸, Алматы, 2/2 кесте");
  assert.deepEqual([kk.salary, kk.schedule, kk.city], ["ауысымына 15 000 ₸", "2/2 кесте", "almaty"]);
  // Запятая внутри суммы не режет её на части
  assert.deepEqual(parseVacancy("Зарплата: 250,000 тг\nДолжность: Повар\nКомпания: Арман"), { salary: "250,000 тг", title: "Повар", company: "Арман" });
  assert.equal(parseVacancy("Требуется повар в кафе «Арман», Астана. Зарплата 250,000 тг, график 2/2").salary, "250,000 тг");
  // «тг.» в конце предложения: график после него свой, а не хвост зарплаты
  assert.deepEqual(parseVacancy("Требуется бариста в кофейню «Зерно», Астана. Зарплата 250 000 тг. График 2/2 с 9:00 до 21:00. Адрес: пр. Мангилик Ел, 55."), {
    title: "Бариста", company: "кофейня «Зерно»", salary: "250 000 тг", schedule: "2/2 с 9:00 до 21:00", address: "пр. Мангилик Ел, 55", city: "astana",
  });
});

test("ссылка hh: сначала страница вакансии на vacante.kz с разметкой JobPosting, без API hh", async () => {
  const ld = {
    "@context": "https://schema.org/", "@type": "JobPosting", title: "Торговый представитель",
    description: "Обязанности: работа с точками.<br>Требования: опыт от года.",
    hiringOrganization: { "@type": "Organization", name: "Максимальный размах" },
    jobLocation: { "@type": "Place", address: { "@type": "PostalAddress", addressLocality: "Астана", streetAddress: "улица Жидебай, 18" } },
    workHours: "6/1, 8 часов",
    baseSalary: { "@type": "MonetaryAmount", currency: "KZT", value: { "@type": "QuantitativeValue", unitText: "MONTH", minValue: 350000, maxValue: 500000 } },
  };
  const html = `<html><script type="application/ld+json">${JSON.stringify(ld).replace(/</g, "\\u003c")}</script>
<script type="application/ld+json">{"@type": "BreadcrumbList"}</script></html>`;
  const asked = [];
  const fetchFn = async (url) => {
    asked.push(String(url));
    return String(url) === "https://vacante.kz/v/hh-140111123/" ? new Response(html) : new Response("forbidden", { status: 403 });
  };
  assert.deepEqual(await fetchPasted({ kind: "hh", id: "140111123" }, fetchFn), {
    title: "Торговый представитель", company: "Максимальный размах", salary: "350 000–500 000 ₸ в месяц", schedule: "6/1, 8 часов",
    address: "улица Жидебай, 18", city: "astana", details: "Обязанности: работа с точками.\nТребования: опыт от года.",
  });
  assert.deepEqual(asked, ["https://vacante.kz/v/hh-140111123/"]);
  // Смена за день; страницы у нас нет и API hh не пускает: null, форма попросит вставить текст
  ld.baseSalary.value = { unitText: "DAY", minValue: 15000 };
  assert.equal((await fetchPasted({ kind: "hh", id: "140111123" }, async () => new Response(`<script type="application/ld+json">${JSON.stringify(ld)}</script>`))).salary, "от 15 000 ₸ за смену");
  assert.equal(await fetchPasted({ kind: "hh", id: "1" }, async () => new Response("nope", { status: 404 })), null);
});

test("длинное объявление попадает в подробности целиком, а не обрывается на 1000 знаках", () => {
  const duties = Array.from({ length: 40 }, (_, i) => `Обязанность номер ${i + 1}: аккуратно и вовремя.`).join("\n");
  const got = parseVacancy(`Требуется юрист\nЗарплата: 400 000 ₸ в месяц\n${duties}`);
  assert.ok(duties.length > 1500);
  assert.match(got.details, /Обязанность номер 40: аккуратно и вовремя/);
  assert.ok(!got.details.endsWith("…"));
});
