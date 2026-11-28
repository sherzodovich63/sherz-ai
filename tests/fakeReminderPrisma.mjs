// minimal in-memory reminder table with the prisma calls the engine uses
export function fakePrisma(rows = []) {
  let id = 1;
  const t = rows.map(r => ({ id: id++, status: 'pending', kind: 'reminder', ...r }));
  const match = (r, w = {}) => Object.entries(w).every(([k, v]) => {
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('lte' in v) return r[k] <= v.lte;
      if ('in' in v) return v.in.includes(r[k]);
    }
    return r[k] === v;
  });
  return {
    rows: t,
    reminder: {
      findMany: async ({ where, take }) => t.filter(r => match(r, where)).sort((a,b)=>a.scheduledFor-b.scheduledFor).slice(0, take ?? 1e9),
      updateMany: async ({ where, data }) => { const hit = t.filter(r => match(r, where)); hit.forEach(r => Object.assign(r, data)); return { count: hit.length }; },
    },
  };
}
