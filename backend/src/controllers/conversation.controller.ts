import type { Request, Response } from 'express';
import { z } from 'zod';
import { getDatabase } from '../db/client';
import { badRequest, unauthorized } from '../errors/http-error';
import { DEFAULT_TITLE } from '../utils/conversation-title';
import * as repository from '../repositories/conversation.repository';

export function userId(req: Request): string {
  if (!req.user) throw unauthorized();
  return req.user.id;
}
export function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (!result.success) throw badRequest('Invalid request.');
  return result.data;
}
const uuid = z.uuid();
const limit = z.string().regex(/^\d{1,2}$/).transform(Number).pipe(z.number().int().min(1).max(50)).optional().default(20);
const offset = z.string().regex(/^\d{1,5}$/).transform(Number).pipe(z.number().int().min(0).max(10000)).optional().default(0);
const after = z.string().regex(/^\d{1,10}$/).transform(Number).pipe(z.number().int().min(0).max(2147483647)).optional().default(0);
export async function create(req: Request, res: Response) {
  const input = parse(z.strictObject({ title: z.string().trim().min(1).max(160).optional() }), req.body ?? {});
  res.status(201).json(await repository.createConversation(getDatabase(), userId(req), input.title));
}
export async function list(req: Request, res: Response) {
  const query = parse(z.strictObject({ limit, offset }), req.query);
  const rows = await repository.listConversations(getDatabase(), userId(req), query.limit + 1, query.offset);
  res.json({ items: rows.slice(0, query.limit), nextOffset: rows.length > query.limit ? query.offset + query.limit : null });
}
export async function get(req: Request, res: Response) {
  res.json(await repository.getConversation(getDatabase(), userId(req), parse(uuid, req.params.id)));
}
export async function rename(req: Request, res: Response) {
  const input = parse(z.strictObject({ title: z.string().trim().min(1).max(160)
    .refine(value => value !== DEFAULT_TITLE && !/[\p{Cc}\p{Cf}]/u.test(value)) }), req.body);
  res.json(await repository.renameConversation(getDatabase(), userId(req), parse(uuid, req.params.id), input.title));
}
export async function remove(req: Request, res: Response) {
  await repository.deleteConversation(getDatabase(), userId(req), parse(uuid, req.params.id));
  res.sendStatus(204);
}
export async function messages(req: Request, res: Response) {
  const query = parse(z.strictObject({ limit, after }), req.query);
  const rows = await repository.listMessages(getDatabase(), userId(req), parse(uuid, req.params.id), query.limit + 1, query.after);
  const items = rows.slice(0, query.limit);
  res.json({ items, nextAfter: rows.length > query.limit ? items.at(-1)?.sequence : null });
}
export async function run(req: Request, res: Response) {
  res.json(await repository.getRun(getDatabase(), userId(req), parse(uuid, req.params.id), parse(uuid, req.params.runId)));
}
