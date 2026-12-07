import type { FastifyRequest } from 'fastify';

export type MultipartResult = {
  fields: Record<string, string>;
  file: { buffer: Buffer; filename: string } | null;
};

/**
 * 一次性读完整个 multipart 请求。
 * 不能只用 req.file() —— 文件流消费完之前，排在它后面的文本字段还没被解析到。
 */
export async function readMultipart(req: FastifyRequest): Promise<MultipartResult> {
  const fields: Record<string, string> = {};
  let file: { buffer: Buffer; filename: string } | null = null;

  for await (const part of req.parts()) {
    if (part.type === 'file') {
      const buffer = await part.toBuffer();
      if (!file) file = { buffer, filename: part.filename || '' };
      else await (part as any).toBuffer?.();
    } else {
      fields[part.fieldname] = String((part as any).value ?? '');
    }
  }

  return { fields, file };
}
