import { z } from 'zod';
import { badRequest } from './errors';

/** Safe as a MySQL key and as a Firestore document id (no "/", not "__reserved__"). */
export const idSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,64}$/, 'must be 1-64 characters of A-Z, a-z, 0-9, "_" or "-"')
  .refine((id) => !/^__.*__$/.test(id), 'is reserved');

export const nameSchema = z.string().trim().min(1).max(100);
export const textSchema = z
  .string()
  .max(4000)
  .refine((text) => text.trim().length > 0, 'must not be blank');

export function parse<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> {
  const result = schema.safeParse(input ?? {});
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`)
      .join('; ');
    throw badRequest(details);
  }
  return result.data;
}
