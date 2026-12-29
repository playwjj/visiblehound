import type { Check, GroupId, GroupScore } from './types.ts';

export function scoreChecks(checks: Check[]): { groups: Record<GroupId, GroupScore>; total: number | null } {
  const max = (cs: Check[]) => cs.reduce((n, c) => n + c.weight, 0);
  const group = (id: GroupId): GroupScore => {
    const all = checks.filter((c) => c.group === id && c.weight > 0);
    const known = all.filter((c) => c.score !== null);
    const m = max(all);
    if (!known.length) return { score: null, max: m };
    return { score: Math.round((known.reduce((n, c) => n + c.weight * c.score!, 0) / max(known)) * m * 10) / 10, max: m };
  };
  const groups = { A: group('A'), B: group('B'), C: group('C') };
  const all = Object.values(groups).filter((g) => g.max > 0);
  // Rendering is the heaviest fact of all; without it a total would only describe robots.txt.
  const rendered = checks.find((c) => c.id === 'server-rendered');
  const known = all.length > 0 && all.every((g) => g.score !== null) && rendered?.score !== null;
  return { groups, total: known ? Math.round((all.reduce((n, g) => n + g.score!, 0) / all.reduce((n, g) => n + g.max, 0)) * 100) : null };
}
