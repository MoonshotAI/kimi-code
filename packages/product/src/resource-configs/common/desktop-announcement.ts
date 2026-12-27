import { z } from 'zod';

import type { ResourceConfigDefinition } from './definition';
import {
  nonEmptyString,
  parseResourceConfigDisplay,
  parseResourceConfigSystems,
  parseResourceConfigTime,
  parseResourceConfigTtlHours,
} from './rules';

export interface DesktopAnnouncementText {
  zh?: string;
  en?: string;
}

export interface DesktopAnnouncementButton {
  role: 'primary' | 'plain';
  action: string;
  text: DesktopAnnouncementText;
  link?: string;
}

export interface DesktopAnnouncement {
  popup_id: string;
  size: 'small' | 'large';
  media: { type: 'image' | 'video'; url: string };
  title: DesktopAnnouncementText;
  maintext: DesktopAnnouncementText;
  buttons: DesktopAnnouncementButton[];
}

const webUrlSchema = z.url({ protocol: /^(?:http|https)$/ });

const textSchema = z
  .object({ zh: z.string().trim().optional(), en: z.string().trim().optional() })
  .refine((text) => Boolean(text.zh) || Boolean(text.en));

const buttonSchema = z
  .object({
    role: z.enum(['primary', 'plain']),
    action: z.string().min(1),
    text: textSchema,
    link: z.string().trim().min(1).optional().catch(undefined),
  })
  .transform(({ link, ...button }) =>
    link === undefined || (button.action === 'link' && !webUrlSchema.safeParse(link).success)
      ? button
      : { ...button, link },
  );

const desktopAnnouncementSchema = z.object({
  popup_id: z.string().trim().min(1),
  size: z.enum(['small', 'large']),
  media: z.object({ type: z.enum(['image', 'video']), url: webUrlSchema }),
  title: textSchema,
  maintext: textSchema,
  buttons: z.array(buttonSchema).min(1).max(2),
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const desktopAnnouncementDefinition: ResourceConfigDefinition<DesktopAnnouncement> = {
  name: 'desktop_announcement',
  client: 'desktop',
  select: 'first',
  items(config) {
    const popups: unknown = isRecord(config) ? config['popups'] : undefined;
    return Array.isArray(popups) ? (popups as unknown[]) : [];
  },
  parse(raw) {
    if (!isRecord(raw)) return null;
    const parsed = desktopAnnouncementSchema.safeParse(raw);
    if (!parsed.success) return null;
    const content = parsed.data;
    const display = parseResourceConfigDisplay(raw['display']);
    return {
      id: content.popup_id,
      rules: {
        minVersion: nonEmptyString(raw['min_version']),
        maxVersion: nonEmptyString(raw['max_version']),
        systems: parseResourceConfigSystems(raw['systems']),
        startTime: parseResourceConfigTime(raw['start_time']),
        endTime: parseResourceConfigTime(raw['end_time']),
        audience: raw['kfc_audience'],
        display,
        ttlHours: display === 'cooldown' ? parseResourceConfigTtlHours(raw['display_ttl_hours']) : undefined,
      },
      content,
    };
  },
};
