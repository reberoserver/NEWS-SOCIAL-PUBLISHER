import type { SocialPlatform } from '../../shared/types.ts';
import { facebookAdapter } from './facebook.ts';
import { instagramAdapter } from './instagram.ts';
import { linkedinAdapter } from './linkedin.ts';
import { tiktokAdapter } from './tiktok.ts';
import type { PlatformAdapter } from './types.ts';
import { youtubeAdapter } from './youtube.ts';

const ADAPTERS: Record<SocialPlatform, PlatformAdapter> = {
  linkedin: linkedinAdapter,
  facebook: facebookAdapter,
  instagram: instagramAdapter,
  youtube: youtubeAdapter,
  tiktok: tiktokAdapter,
};

export function getPlatformAdapter(platform: SocialPlatform): PlatformAdapter {
  const adapter = ADAPTERS[platform];
  if (!adapter) {
    throw new Error(`Unsupported publishing platform: ${String(platform)}`);
  }
  return adapter;
}

export function listPlatformAdapters(): PlatformAdapter[] {
  return Object.values(ADAPTERS);
}
