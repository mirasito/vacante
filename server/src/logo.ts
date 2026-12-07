import { readFileSync } from "node:fs";

/** Логотип «.вакантэ» прямо в странице (data:), чтобы не ослаблять CSP. Нет файла — просто текст.
 *  Общий для профиля соискателя (page.ts) и кабинета работодателя (employer-cabinet.ts). */
function logoData(name: string): string | null {
  try {
    return `data:image/png;base64,${readFileSync(new URL(`../assets/${name}`, import.meta.url)).toString("base64")}`;
  } catch {
    return null;
  }
}
export const LOGO = { dark: logoData("logo-dark.png"), light: logoData("logo-light.png") };
