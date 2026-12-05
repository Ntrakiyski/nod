import { useRef, type CSSProperties } from 'react';
import { creature, creatureGrid } from '../../shared/bot-creature';
import { avatarCreature, avatarUpload, type BotStatus } from '../../shared/bots';
import { BrandMark } from './brand';

type Size = 'sm' | 'md' | 'lg';

export function NodAvatar({ size = 'md' }: { size?: Size }) {
  return (
    <span className={`av av-${size} av-nod`} aria-hidden="true">
      <BrandMark />
    </span>
  );
}

function useChangeKey(signature: string) {
  const shown = useRef(signature);
  const changed = useRef(false);
  if (shown.current !== signature) {
    shown.current = signature;
    changed.current = true;
  }
  return changed.current ? signature : undefined;
}

const path = (pixels: readonly (readonly [number, number])[]) =>
  pixels.map(([x, y]) => `M${x} ${y}h1v1h-1z`).join('');

export function Creature({ seed, status = 'idle' }: { seed: string; status?: BotStatus }) {
  const drawn = creature(seed, status);
  return (
    <svg
      className="av-creature"
      viewBox={`0 0 ${creatureGrid} ${creatureGrid}`}
      shapeRendering="crispEdges"
      style={{ '--creature-hue': drawn.hue } as CSSProperties}
      aria-hidden="true"
      focusable="false"
    >
      <rect className="av-creature-ground" width={creatureGrid} height={creatureGrid} />
      <path className="av-creature-speckle" d={path(drawn.speckle)} />
      <path className="av-creature-body" d={path(drawn.body)} />
      <path className="av-creature-shade" d={path(drawn.shade)} />
      <path className="av-creature-face" d={path(drawn.face)} />
    </svg>
  );
}

export function BotAvatar({
  id,
  name,
  avatar,
  status,
  size = 'md',
  label = false,
}: {
  id: string;
  name: string;
  avatar: string;
  status?: BotStatus;
  size?: Size;
  label?: boolean;
}) {
  const image = avatarUpload(avatar) ? avatar : '';
  const seed = avatarCreature(avatar);
  const changeKey = useChangeKey(image || avatar || `creature:${id}`);
  const changed = changeKey ? ' av-changed' : '';
  const a11y = label
    ? ({ role: 'img', 'aria-label': name } as const)
    : ({ 'aria-hidden': true } as const);
  if (image)
    return (
      <span key={changeKey} className={`av av-${size} av-image${changed}`} {...a11y}>
        <img src={image} alt="" draggable={false} />
      </span>
    );
  if (avatar && !seed)
    return (
      <span key={changeKey} className={`av av-${size} av-mark${changed}`} {...a11y}>
        {avatar}
      </span>
    );
  return (
    <span key={changeKey} className={`av av-${size} av-generated${changed}`} {...a11y}>
      <Creature seed={seed ?? id} status={status} />
    </span>
  );
}
