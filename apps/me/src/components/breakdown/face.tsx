"use client";

import type { CSSProperties } from "react";
import { useEffect, useRef, useState } from "react";
import type { ViewPerson } from "@/lib/breakdown/view";

/** A dark tint that is always the same for the same man. */
function tintOf(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return `hsl(${hash % 360}, 38%, 26%)`;
}

/**
 * A larger copy of a photo, where the avatar's host puts the size in the
 * address: a 72px thumbnail is mush at the size of a card. Any other address
 * comes back as it is.
 */
export function biggerPhoto(url: string, size: 192 | 512): string {
  if (/^https:\/\/avatars\.slack-edge\.com\//i.test(url)) {
    return url.replace(/_(24|32|48|72)(\.[a-z]+)$/i, `_${size}$2`);
  }
  if (/^https:\/\/([a-z0-9]+\.)?gravatar\.com\//i.test(url)) {
    return url.replace(/([?&]s=)(24|32|48|72)\b/, `$1${size}`);
  }
  return url;
}

/**
 * A man's face in a circle, for any scene: his avatar, or his initial on a
 * tint of his own when he has none (or it won't load). Size it from outside
 * with a width; the initial scales with it. Where it is drawn big, ask for
 * a `large` copy: the photo as given is used if there is no larger one.
 *
 *   <Face person={mate} style={{ width: 64 }} />
 */
export function Face({
  person,
  large,
  className,
  style,
}: {
  person: ViewPerson | null | undefined;
  /** The size, in pixels, of the copy to ask its host for. */
  large?: 192 | 512;
  className?: string;
  style?: CSSProperties;
}) {
  // Addresses that would not load, so the next best is tried
  const [failed, setFailed] = useState<string[]>([]);
  const name = person?.displayName ?? "";
  const given = person?.photoUrl ?? null;
  const candidates =
    given === null ? [] : large ? [biggerPhoto(given, large), given] : [given];
  const src = candidates.find((url) => !failed.includes(url)) ?? null;
  // A photo sent with the page can fail before `onError` is attached, and
  // that error is not fired again: look at how the image stands on mount
  const img = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const el = img.current;
    if (src && el?.complete && el.naturalWidth === 0) {
      setFailed((urls) => (urls.includes(src) ? urls : [...urls, src]));
    }
  }, [src]);
  return (
    <span
      className={className ? `bb-face ${className}` : "bb-face"}
      style={style}
    >
      {src ? (
        // A plain img: avatars come from any host a man chose, which
        // next/image would refuse without a remote pattern for each
        // eslint-disable-next-line @next/next/no-img-element
        <img
          ref={img}
          src={src}
          alt=""
          draggable={false}
          referrerPolicy="no-referrer"
          onError={() => setFailed((urls) => [...urls, src])}
        />
      ) : (
        <svg viewBox="0 0 40 40" aria-hidden="true">
          <circle cx="20" cy="20" r="20" fill={tintOf(name)} />
          <text x="20" y="21.5" textAnchor="middle" dominantBaseline="middle">
            {name.trim().charAt(0) || "?"}
          </text>
        </svg>
      )}
    </span>
  );
}
