import { useState } from 'react';
import { cn, initialsOf } from '@/lib/utils';

/** Solid colours, each dark enough for white initials to read clearly. */
const COLOURS = ['bg-brand', 'bg-[#6d5dd3]', 'bg-[#d4502f]', 'bg-[#0f8a63]', 'bg-[#b26a00]', 'bg-[#0e7490]'];

function hash(value: string) {
  let h = 0;
  for (let i = 0; i < value.length; i++) h = (h * 31 + value.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/** The colour a name always gets, so the same person has the same colour everywhere. */
function colourFor(name: string) {
  return COLOURS[hash(name) % COLOURS.length];
}

/**
 * The photo when there is one and it loads; otherwise nothing, so the caller's initials show through.
 * Decorative (`alt=""`): the person's name is always written next to it.
 */
function Photo({ src }: { src?: string | null }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) return null;
  return <img src={src} alt="" loading="lazy" onError={() => setFailed(true)} className="absolute inset-0 size-full object-cover" />;
}

/** Small round avatar: the person's photo, or their initials on a colour that stays the same for each name. */
export function Avatar({ name, label, src, className }: { name: string; label?: string; src?: string | null; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'relative grid size-9 shrink-0 place-items-center overflow-hidden rounded-full text-[13px] font-bold text-white shadow-sm',
        colourFor(name),
        className,
      )}
    >
      {label ?? initialsOf(name)}
      <Photo src={src} />
    </span>
  );
}

/** Large square portrait for grid cards: the photo fills it, or big initials until a photo is added. */
export function ProfilePhoto({ name, src, className }: { name: string; src?: string | null; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'relative grid aspect-square w-full place-items-center overflow-hidden rounded-[12px] text-4xl font-extrabold tracking-wide text-white',
        colourFor(name),
        className,
      )}
    >
      {initialsOf(name)}
      <Photo src={src} />
    </span>
  );
}
