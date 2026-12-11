import { Clapperboard, Facebook, Instagram, Linkedin, Youtube } from 'lucide-react';
import { getPlatformSpec, isValidSocialPlatform } from '../../shared/platforms';
import type { SocialPlatform } from '../../shared/types';

interface PlatformBadgeProps {
  platform: SocialPlatform | string;
  compact?: boolean;
}

export function PlatformIcon({
  platform,
  className = 'w-3.5 h-3.5',
}: {
  platform: SocialPlatform | string;
  className?: string;
}) {
  const p = isValidSocialPlatform(platform) ? platform : 'linkedin';
  switch (p) {
    case 'facebook':
      return <Facebook className={`${className} text-[#38bdf8] shrink-0`} />;
    case 'instagram':
      return <Instagram className={`${className} text-[#f472b6] shrink-0`} />;
    case 'youtube':
      return <Youtube className={`${className} text-[#f87171] shrink-0`} />;
    case 'tiktok':
      return <Clapperboard className={`${className} text-[#2dd4bf] shrink-0`} />;
    default:
      return <Linkedin className={`${className} text-[#60a5fa] shrink-0`} />;
  }
}

export function PlatformBadge({ platform, compact = false }: PlatformBadgeProps) {
  const resolved: SocialPlatform = isValidSocialPlatform(platform) ? platform : 'linkedin';
  const spec = getPlatformSpec(resolved);

  const boxColors: Record<SocialPlatform, string> = {
    linkedin: 'bg-[#0A66C2]/15 border-[#0A66C2]/35 text-[#93c5fd]',
    facebook: 'bg-[#1877F2]/15 border-[#1877F2]/35 text-[#7dd3fc]',
    instagram: 'bg-[#E4405F]/15 border-[#E4405F]/35 text-[#f9a8d4]',
    youtube: 'bg-[#FF0000]/15 border-[#FF0000]/35 text-[#fca5a5]',
    tiktok: 'bg-[#25F4EE]/10 border-[#25F4EE]/30 text-[#5eead4]',
  };

  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] font-medium border rounded-md whitespace-nowrap ${boxColors[resolved]}`}
    >
      <PlatformIcon platform={resolved} className="w-3 h-3" />
      <span>{compact ? spec.shortLabel : spec.label}</span>
    </span>
  );
}
