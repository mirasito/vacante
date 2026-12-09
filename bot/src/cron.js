// Запасной будильник для часового обновления сайта. Расписание GitHub Actions может
// опаздывать на час или пропускать запуски, поэтому воркер раз в час смотрит, когда
// последний раз запускался update.yml, и запускает его сам, если давно не было.
// Нужен секрет GH_DISPATCH_TOKEN: токен GitHub с правом Actions: Read and write на репозиторий.

const WORKFLOW = "update.yml";
export const STALE_MINUTES = 50;

function github(env) {
  const headers = {
    Authorization: `Bearer ${env.GH_DISPATCH_TOKEN}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "vacante-bot",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  return { api: `https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/${WORKFLOW}`, headers };
}

// Запустить обновление сайта сейчас (например, когда модератор одобрил вакансию)
export async function dispatchUpdate(env, fetchFn = fetch) {
  const { api, headers } = github(env);
  const r = await fetchFn(`${api}/dispatches`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ ref: "main" }),
  });
  if (!r.ok) throw new Error(`GitHub dispatch: ${r.status}`);
}

export async function wakeUpdate(env, now = Date.now(), fetchFn = fetch) {
  if (!env.GH_DISPATCH_TOKEN) return "no-token";
  const { api, headers } = github(env);
  const runs = await fetchFn(`${api}/runs?per_page=1`, { headers });
  if (!runs.ok) throw new Error(`GitHub runs: ${runs.status}`);
  const last = (await runs.json()).workflow_runs?.[0];
  if (last && now - Date.parse(last.created_at) < STALE_MINUTES * 60_000) return "recent";
  await dispatchUpdate(env, fetchFn);
  return "dispatched";
}

// Утренние workflow: ролики, черновик поста и мультик дня для модераторов. Расписание GitHub их пропускало
// целиком (16.11.2026 не пришло ни то, ни другое; 09.12 мультик в 8:20 не запустился), поэтому расписания
// у них нет: запускает только этот будильник. Каждый — с первого тика после своего часа (from, минут от
// полуночи UTC), один раз в день; если тик сорвался, догоняет до полудня по Казахстану.
export const DAILY = [
  { workflow: "video.yml", from: 2 * 60 + 20 }, // 7:20 по Казахстану
  { workflow: "draft.yml", from: 2 * 60 + 20 },
  { workflow: "cartoon-daily.yml", from: 3 * 60 + 20 }, // 8:20: мультик дня приходит к ~8:50
];
const DAILY_UNTIL = 7 * 60; // 12:00 по Казахстану: позже утренние ролики уже не нужны

export async function wakeDaily(env, now = Date.now(), fetchFn = fetch) {
  if (!env.GH_DISPATCH_TOKEN) return "no-token";
  const at = new Date(now);
  const minutes = at.getUTCHours() * 60 + at.getUTCMinutes();
  const today = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());
  const { headers } = github(env);
  const out = {};
  for (const { workflow, from } of DAILY) {
    if (minutes < from || minutes >= DAILY_UNTIL) {
      out[workflow] = "not-due";
      continue;
    }
    const api = `https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/${workflow}`;
    try {
      // только main: сборки мультика на рабочих ветках (push) не значат, что сегодня его уже отправили
      const runs = await fetchFn(`${api}/runs?per_page=1&branch=main`, { headers });
      if (!runs.ok) throw new Error(`GitHub runs: ${runs.status}`);
      const last = (await runs.json()).workflow_runs?.[0];
      if (last && Date.parse(last.created_at) >= today) {
        out[workflow] = "done"; // сегодня уже запускали, в том числе вручную
        continue;
      }
      const r = await fetchFn(`${api}/dispatches`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ ref: "main" }),
      });
      if (!r.ok) throw new Error(`GitHub dispatch: ${r.status}`);
      out[workflow] = "dispatched";
    } catch (err) {
      out[workflow] = `error: ${err.message}`; // сбой одного не мешает другому, следующий тик повторит
    }
  }
  return out;
}

// Отчёт Мирасу в личку (report.yml, vacante/report.py). Расписание GitHub в этом репозитории опаздывает на часы
// или пропускает запуск (09.12.2026 отчёт в 9:00 не пришёл вовсе), поэтому его запускает этот будильник: первый тик
// после 9:00 по Казахстану (04:00 UTC; тики в :25 — около 9:25), один раз в день, а если тик сорвался — до 15:00.
// Отправку от проверки без отправки отличает название запуска (run-name в report.yml): проверку будильник не считает.
export const REPORT = "report.yml";
export const REPORT_TITLE = "Отчёт в личку";
const REPORT_FROM = 4 * 60; // минут от полуночи UTC
const REPORT_UNTIL = 10 * 60;

export async function wakeReport(env, now = Date.now(), fetchFn = fetch) {
  if (!env.GH_DISPATCH_TOKEN) return "no-token";
  const at = new Date(now);
  const minutes = at.getUTCHours() * 60 + at.getUTCMinutes();
  if (minutes < REPORT_FROM || minutes >= REPORT_UNTIL) return "not-due";
  const today = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());
  const { headers } = github(env);
  const api = `https://api.github.com/repos/${env.GITHUB_REPO}/actions/workflows/${REPORT}`;
  const runs = await fetchFn(`${api}/runs?per_page=20`, { headers });
  if (!runs.ok) throw new Error(`GitHub runs: ${runs.status}`);
  // До run-name (09.12) ручной запуск назывался просто «Отчёт»: такой сегодняшний тоже считается, чтобы в день
  // выкладки отчёт не пришёл второй раз
  const sent = ((await runs.json()).workflow_runs || []).some((r) => Date.parse(r.created_at) >= today
    && (r.display_title === REPORT_TITLE || (r.display_title === "Отчёт" && r.event === "workflow_dispatch")));
  if (sent) return "done"; // сегодня уже отправляли, в том числе вручную
  // Без inputs: kind=auto (вчера, по понедельникам неделя, первого — месяц) и send=true по умолчанию
  const r = await fetchFn(`${api}/dispatches`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ ref: "main" }),
  });
  if (!r.ok) throw new Error(`GitHub dispatch: ${r.status}`);
  return "dispatched";
}
