import { z } from "zod";

export const badgeSchema = z.object({
  count: z.number().int().nonnegative().safe(),
  revision: z.string().regex(/^(0|[1-9]\d{0,18})$/),
  scope: z.string().regex(/^[a-f0-9]{32}$/),
  privatePush: z.boolean(),
});

export type BadgeState = z.infer<typeof badgeSchema>;

export const pushStateSchema = badgeSchema.extend({
  endpoint: z.string().url(),
  p256dh: z.string().min(1),
  auth: z.string().min(1),
  origin: z.string().url().nullable(),
});

export const subscriptionSchema = z.object({
  endpoint: z.string().url().max(2048),
  p256dh: z.string().trim().min(1).max(1024),
  auth: z.string().trim().min(1).max(1024),
});
