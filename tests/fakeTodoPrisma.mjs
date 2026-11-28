// in-memory Todo table with the prisma calls todoService uses. update() behaves like Prisma: by unique id only.
export function fakeTodoPrisma() {
  let id = 1; const rows = [];
  const match = (r, w) => Object.entries(w).every(([k, v]) => v === undefined ? true : r[k] === v); // undefined filter = ignored, exactly like Prisma
  return {
    rows,
    todo: {
      create: async ({ data }) => { const r = { id: id++, done: false, createdAt: new Date(), ...data }; rows.push(r); return { ...r }; },
      findMany: async ({ where, take }) => rows.filter(r => match(r, where)).slice(0, take ?? 1e9).map(r => ({ ...r })),
      findFirst: async ({ where }) => { const r = rows.find(r => match(r, where)); return r ? { ...r } : null; },
      update: async ({ where, data }) => { const r = rows.find(r => r.id === where.id); if (!r) throw Object.assign(new Error('P2025'), { code: 'P2025' }); Object.assign(r, data); return { ...r }; },
      updateMany: async ({ where, data }) => { const h = rows.filter(r => match(r, where)); h.forEach(r => Object.assign(r, data)); return { count: h.length }; },
      deleteMany: async ({ where }) => { const h = rows.filter(r => match(r, where)); h.forEach(r => rows.splice(rows.indexOf(r), 1)); return { count: h.length }; },
    },
  };
}
