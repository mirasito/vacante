// Когда после отклика спрашивать «Где вы работали раньше?» (AskJobs.tsx). Без React, чтобы проверять тестами.
import type { Experience, JobTerm, Profile } from '../server';

/** «Пропустить» — не спрашивать столько дней. */
export const SKIP_DAYS = 3;

/** Человек нажал «Пропустить» меньше SKIP_DAYS дней назад. */
export const skippedRecently = (skippedAt: number, now: number) => now - skippedAt < SKIP_DAYS * 86_400_000;

/** Спрашивать ли: профиль есть, мест работы в нём нет, и «опыта пока нет» человек не отвечал. */
export const needsJobs = (p: Profile | null) => !!p && !(p.jobs ?? []).length && p.experience !== 'none';

const EXPERIENCE_OF: Record<JobTerm, Experience> = { lt6m: 'lt1', '6to12': 'lt1', '1to3': '1to3', gt3: 'gt3' };

/** Опыт после ответа: уже указанный не трогаем, а пустой (короткая анкета) берём из срока на последнем месте. */
export const experienceFrom = (current: Experience | null, term: JobTerm): Experience => current ?? EXPERIENCE_OF[term];
