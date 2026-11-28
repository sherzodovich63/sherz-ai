// src/brain/todoService.js

/**
 * Todo qo‘shish
 */
export async function addTodo(prisma, userId, text) {
  const todo = await prisma.todo.create({
    data: {
      userId,
      text,
      done: false, // default holatda bajarilmagan
    },
  });

  return todo;
}

/**
 * Todo ro‘yxatini olish
 *
 * includeDone = true bo‘lsa — hammasi (done bo‘lganlari ham),
 * includeDone = false bo‘lsa — faqat bajarilmaganlari
 */
export async function listTodos(
  prisma,
  userId,
  { includeDone = false, limit = 20 } = {}
) {
  const todos = await prisma.todo.findMany({
    where: {
      userId,
      ...(includeDone ? {} : { done: false }),
    },
    orderBy: { createdAt: 'asc' },
    take: limit,
  });

  return todos;
}

/**
 * Todo ni bajarildi deb belgilash
 */
export async function completeTodo(prisma, userId, id, done = true) {
  // Ownership is part of the query itself: only this user's row can change.
  // (Without userId, Prisma drops the filter and would touch anyone's row.)
  if (!userId) throw new Error('USER_REQUIRED');

  const result = await prisma.todo.updateMany({
    where: { id, userId },
    data: { done },
  });
  if (result.count === 0) throw new Error('TODO_NOT_FOUND'); // missing OR someone else's: same answer

  return prisma.todo.findFirst({ where: { id, userId } });
}

/**
 * Todo matnini yangilash
 */
export async function updateTodo(prisma, userId, id, newText) {
  const text = (newText || '').toString().trim();
  if (!text) {
    throw new Error('EMPTY_TEXT');
  }

  // Ownership is part of the query itself: only this user's row can change.
  if (!userId) throw new Error('USER_REQUIRED');

  const result = await prisma.todo.updateMany({
    where: { id, userId },
    data: { text },
  });
  if (result.count === 0) throw new Error('TODO_NOT_FOUND'); // missing OR someone else's: same answer

  return prisma.todo.findFirst({ where: { id, userId } });
}

/**
 * Todo ni o‘chirish
 */
export async function deleteTodo(prisma, userId, id) {
  // deleteMany ishlatyapmiz: userId bo‘yicha ham filtrlasa xavfsizroq
  const result = await prisma.todo.deleteMany({
    where: {
      id,
      userId,
    },
  });

  return {
    deletedCount: result.count,
  };
}
