import { createHash } from 'node:crypto';
import { and, count, desc, eq } from 'drizzle-orm';
import { getDatabase, type Database, type Transaction, type DatabaseExecutor } from '../db/client';
import { memories, users, type Memory } from '../db/schema';
import { HttpError } from '../errors/http-error';
import { memoryContext, rankMemory, type MemoryText } from './relevance';

export const MAX_MEMORIES = 100;
const fields = { id: memories.id, title: memories.title, content: memories.content, createdAt: memories.createdAt, updatedAt: memories.updatedAt };
function publicMemory({ id, title, content, createdAt, updatedAt }: Memory) { return { id, title, content, createdAt, updatedAt }; }
const missing = () => new HttpError(404, 'Memory not found.');
export async function recallMemory(db:DatabaseExecutor,userId:string,query:string){
  const rows=await db.select(fields).from(memories).where(eq(memories.userId,userId)).orderBy(desc(memories.updatedAt),desc(memories.id)).limit(MAX_MEMORIES);
  return memoryContext(query.trim()?rankMemory(rows,query):rows);
}
export const memoryFingerprint=(items:readonly MemoryText[])=>createHash('sha256').update(JSON.stringify(items)).digest('hex');
export class MemoryRepository {
  constructor(private readonly database: () => Database = getDatabase) {}
  async list(userId: string, query?: string) {
    const rows = await this.database().select(fields).from(memories).where(eq(memories.userId, userId)).orderBy(desc(memories.updatedAt), desc(memories.id)).limit(MAX_MEMORIES);
    return query?.trim() ? rankMemory(rows, query) : rows;
  }
  async recall(userId: string, query: string) { return recallMemory(this.database(),userId,query); }
  async create(userId: string, input: MemoryText) {
    return this.database().transaction(tx => createMemoryInTransaction(tx, userId, input));
  }
  async get(userId: string, id: string) {
    const [row] = await this.database().select(fields).from(memories).where(and(eq(memories.userId, userId), eq(memories.id, id)));
    if (!row) throw missing();
    return row;
  }
  async update(userId: string, id: string, input: MemoryText) {
    return this.database().transaction(async tx=>{
      await tx.select({id:users.id}).from(users).where(eq(users.id,userId)).for('update');
      const [row]=await tx.update(memories).set({...input,updatedAt:new Date()}).where(and(eq(memories.userId,userId),eq(memories.id,id))).returning(fields);
      if(!row)throw missing();return row;
    });
  }
  async remove(userId: string, id: string) {
    await this.database().transaction(async tx=>{
      await tx.select({id:users.id}).from(users).where(eq(users.id,userId)).for('update');
      const [row]=await tx.delete(memories).where(and(eq(memories.userId,userId),eq(memories.id,id))).returning({id:memories.id});
      if(!row)throw missing();
    });
  }
  async clear(userId: string) {
    await this.database().transaction(async tx => {
      await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
      await tx.delete(memories).where(eq(memories.userId, userId));
    });
  }
}

export async function createMemoryInTransaction(tx: Transaction, userId: string, input: MemoryText) {
  // Serialize creates per user, including concurrent retries; cap storage.
  const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
  if (!user) throw new HttpError(401, 'Authentication required.');
  const [existing] = await tx.select().from(memories).where(and(eq(memories.userId, userId), eq(memories.title, input.title), eq(memories.content, input.content))).limit(1);
  if (existing) return publicMemory(existing);
  const [total] = await tx.select({ n: count() }).from(memories).where(eq(memories.userId, userId));
  if (total.n >= MAX_MEMORIES) throw new HttpError(409, 'Memory limit reached. Delete an existing memory first.');
  const [row] = await tx.insert(memories).values({ userId, ...input }).returning();
  return publicMemory(row);
}
