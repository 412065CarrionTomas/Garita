import { z } from 'zod';

export const graceRetryResponseSchema = z
  .object({
    initPoint: z.url({ protocol: /^https$/ }),
    expiresAt: z.iso.datetime(),
  })
  .strict();
export const gracePaymentMethodResponseSchema = z
  .object({ url: z.url({ protocol: /^https$/ }) })
  .strict();
export const graceRetryRequestSchema = z.object({}).strict();
export type GraceRetryResponse = z.infer<typeof graceRetryResponseSchema>;
