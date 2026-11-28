// Training-ground levels. Same formula as the playground (game-platform core: 03-xp.js) — keep both in sync.
// XP = 10 per finished mission + 30 per star. Level n -> n+1 needs 100 + 50*(n-1) XP.
export const xpOf = (m: Record<string, { stars?: number }> = {}) => Object.values(m).reduce((a, r) => a + 10 + 30 * (r.stars || 0), 0);
export const TITLES = {
  he: ['טירון', 'חניך', 'מתלמד', 'מרכיב', 'מכונאי', 'טכנאי', 'בונה רובוטים', 'מהנדס צעיר', 'מהנדס', 'מהנדס בכיר', 'ראש צוות', 'אגדת 3211'],
  en: ['Rookie', 'Trainee', 'Apprentice', 'Assembler', 'Mechanic', 'Technician', 'Robot builder', 'Junior engineer', 'Engineer', 'Senior engineer', 'Team lead', 'Legend of 3211'],
};
const need = (n: number) => 100 + 50 * (n - 1);
export function level(xp: number) {
  let n = 1, start = 0;
  while (n < TITLES.he.length && xp >= start + need(n)) { start += need(n); n++; }
  return n;
}
