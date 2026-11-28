// A small in-memory stand-in for the Prisma client — just enough to exercise routes/account.js and the security log.
let seq = 0;
const id = () => 'id' + (++seq);
function match(row, where = {}) {
  return Object.entries(where).every(([k, v]) => {
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('not' in v) return row[k] !== v.not;
      if ('gt' in v) return row[k] > v.gt;
      if ('lt' in v) return row[k] < v.lt;
      if (k.includes('_')) { const [a, b] = k.split('_'); return row[a] === v[a] && row[b] === v[b]; }
      return true;
    }
    if (v === null) return row[k] == null;
    return row[k] === v;
  });
}
function model(name, hooks = {}) {
  const rows = [];
  const api = {
    rows,
    findUnique: async ({ where }) => {
      const key = Object.keys(where)[0];
      if (key.includes('_')) { const [a, b] = key.split('_'); return rows.find((r) => r[a] === where[key][a] && r[b] === where[key][b]) || null; }
      return rows.find((r) => r[key] === where[key]) || null;
    },
    findFirst: async ({ where } = {}) => rows.find((r) => match(r, where)) || null,
    findMany: async ({ where, orderBy, take, select } = {}) => {
      let out = rows.filter((r) => match(r, where));
      if (orderBy) { const [[k, d]] = Object.entries(orderBy); out = [...out].sort((a, b) => (a[k] > b[k] ? 1 : -1) * (d === 'desc' ? -1 : 1)); }
      if (take) out = out.slice(0, take);
      return out.map((r) => ({ ...r }));
    },
    count: async ({ where } = {}) => rows.filter((r) => match(r, where)).length,
    create: async ({ data }) => { const r = { id: id(), createdAt: new Date(), ...hooks.defaults, ...data }; rows.push(r); return { ...r }; },
    update: async ({ where, data }) => { const r = rows.find((x) => match(x, where)); if (!r) throw new Error('not found'); Object.assign(r, data); return { ...r }; },
    updateMany: async ({ where, data }) => { const hit = rows.filter((r) => match(r, where)); hit.forEach((r) => Object.assign(r, data)); return { count: hit.length }; },
    upsert: async ({ where, update, create }) => {
      const key = Object.keys(where)[0]; let r;
      if (key.includes('_')) { const [a, b] = key.split('_'); r = rows.find((x) => x[a] === where[key][a] && x[b] === where[key][b]); }
      else r = rows.find((x) => x[key] === where[key]);
      if (r) { Object.assign(r, update); return { ...r }; }
      const n = { id: id(), createdAt: new Date(), firstSeenAt: new Date(), ...create }; rows.push(n); return { ...n };
    },
    delete: async ({ where }) => { const i = rows.findIndex((r) => match(r, where)); if (i < 0) throw new Error('not found'); return rows.splice(i, 1)[0]; },
    deleteMany: async ({ where } = {}) => { let n = 0; for (let i = rows.length - 1; i >= 0; i--) if (match(rows[i], where)) { rows.splice(i, 1); n++; } return { count: n }; },
  };
  return api;
}
export function fakePrisma() {
  const names = ['user', 'userDevice', 'securityEvent', 'revokedSession', 'message', 'conversation', 'fact', 'emotionLog', 'moodEntry', 'journalEntry', 'todo', 'reminder',
    'userPref', 'workSpace', 'generatedFile', 'voiceClone', 'skill', 'skillEvent', 'habitEvent', 'profileSummaryCache', 'proactiveEvent', 'userProactivePolicy', 'proactiveInbox',
    'pushSubscription', 'agentAction', 'userPattern', 'agentRun', 'agentSettings', 'helperDevice', 'userProfile'];
  const p = {};
  for (const n of names) p[n] = model(n);
  p.$transaction = async (list) => Promise.all(list);
  // deleting a user cascades like the real schema does
  const del = p.user.delete;
  p.user.delete = async (args) => {
    const u = await del(args);
    for (const m of ['userDevice', 'securityEvent', 'message', 'conversation', 'fact', 'emotionLog', 'workSpace', 'generatedFile', 'userProfile']) await p[m].deleteMany({ where: { userId: u.id } });
    return u;
  };
  return p;
}
