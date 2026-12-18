/**
 * A bot's drawn avatar (Misha 15.12: "иконки для ботов чуть более интересные,
 * красивые"): sixteen small pictures drawn in code — a soft two-tone gradient
 * disc and one bold light shape (a sun rising, a tide, an owl's eyes…), read
 * at 20 px in the sidebar and still calm at 56 px on top of the bot's
 * settings. The disc carries its own colors, so it sits the same on the dark
 * and the light theme.
 *
 * @module components/uno2/BotAvatarArt
 */
import { type ReactNode, useId } from "react";

import { cn } from "../../lib/utils";
import type { BotAvatarName } from "./botProfile.logic";

/** The light of every shape: warm paper, never pure white. */
const LIGHT = "#FFF8EE";

interface AvatarArt {
  /** The disc's gradient, top-left → bottom-right. */
  readonly from: string;
  readonly to: string;
  /** The darker ink for details on the light shape. */
  readonly ink: string;
  readonly draw: (ink: string) => ReactNode;
}

const ART: Readonly<Record<BotAvatarName, AvatarArt>> = {
  dawn: {
    from: "#F7BE93",
    to: "#D8697F",
    ink: "#9B3B52",
    draw: () => (
      <>
        <path d="M10.5 26.5a9.5 9.5 0 0 1 19 0z" fill={LIGHT} />
        <rect x="7" y="28.5" width="26" height="2.6" rx="1.3" fill={LIGHT} opacity=".85" />
        <rect x="12" y="33" width="16" height="2.4" rx="1.2" fill={LIGHT} opacity=".5" />
      </>
    ),
  },
  tide: {
    from: "#7ACBCB",
    to: "#2E6A97",
    ink: "#1F4D70",
    draw: () => (
      <>
        <circle cx="27" cy="12.5" r="3.6" fill={LIGHT} opacity=".9" />
        <path
          d="M5 21.5c3.6-3.4 7.2-3.4 10.8 0s7.2 3.4 10.8 0 6-3 8.4-1.4"
          stroke={LIGHT}
          strokeWidth="3.2"
          strokeLinecap="round"
          fill="none"
        />
        <path
          d="M5 29c3.6-3.4 7.2-3.4 10.8 0s7.2 3.4 10.8 0 6-3 8.4-1.4"
          stroke={LIGHT}
          strokeWidth="3.2"
          strokeLinecap="round"
          fill="none"
          opacity=".55"
        />
      </>
    ),
  },
  orbit: {
    from: "#9C97F2",
    to: "#4A3CA6",
    ink: "#3A2E87",
    draw: () => (
      <>
        <circle cx="20" cy="20" r="7.6" fill={LIGHT} />
        <ellipse
          cx="20"
          cy="20"
          rx="14.5"
          ry="4.6"
          transform="rotate(-22 20 20)"
          stroke={LIGHT}
          strokeWidth="2.2"
          fill="none"
          opacity=".8"
        />
        <circle cx="31.5" cy="11" r="1.6" fill={LIGHT} />
      </>
    ),
  },
  moss: {
    from: "#A6DA9C",
    to: "#3B8A6E",
    ink: "#2F6E57",
    draw: (ink) => (
      <>
        <path d="M11 29c0-11 7.5-17.5 18.5-17.5 0 10.5-6.8 17.5-18.5 17.5z" fill={LIGHT} />
        <path
          d="M12.5 27.5l11-11"
          stroke={ink}
          strokeWidth="1.6"
          strokeLinecap="round"
          opacity=".45"
        />
      </>
    ),
  },
  moon: {
    from: "#4A5C9E",
    to: "#1D2752",
    ink: "#1D2752",
    draw: () => (
      <>
        <path d="M23.5 10.2a10 10 0 1 0 6.9 15.2 8 8 0 0 1-6.9-15.2z" fill="#F8E6BC" />
        <circle cx="29" cy="12" r="1.3" fill="#F8E6BC" />
        <circle cx="32" cy="17.5" r=".9" fill="#F8E6BC" opacity=".8" />
      </>
    ),
  },
  bloom: {
    from: "#F7B0C8",
    to: "#D45F7C",
    ink: "#A23C58",
    draw: () => (
      <>
        {[
          [20, 13.6],
          [26.1, 18],
          [23.8, 25.2],
          [16.2, 25.2],
          [13.9, 18],
        ].map(([cx, cy]) => (
          <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r="5.2" fill={LIGHT} opacity=".92" />
        ))}
        <circle cx="20" cy="20.2" r="3.4" fill="#F5C45E" />
      </>
    ),
  },
  peak: {
    from: "#AFCDF3",
    to: "#7381D2",
    ink: "#4E5AAE",
    draw: (ink) => (
      <>
        <circle cx="28.5" cy="12.5" r="2.8" fill={LIGHT} opacity=".85" />
        <path d="M5 31l10.5-15 6.2 8.4 4.3-5.6L35 31z" fill={LIGHT} />
        <path d="M15.5 16l3.2 4.4h-6.3z" fill={ink} opacity=".25" />
      </>
    ),
  },
  pebble: {
    from: "#BFE8CF",
    to: "#55A687",
    ink: "#245544",
    draw: (ink) => (
      <>
        <path
          d="M20 9.5c7.2 0 11.5 5.2 11.5 12s-4.3 9.5-11.5 9.5-11.5-2.7-11.5-9.5S12.8 9.5 20 9.5z"
          fill={LIGHT}
        />
        <circle cx="16.4" cy="20.5" r="2" fill={ink} />
        <circle cx="23.6" cy="20.5" r="2" fill={ink} />
        <path
          d="M18 25.2c1.2 1 2.8 1 4 0"
          stroke={ink}
          strokeWidth="1.5"
          strokeLinecap="round"
          fill="none"
        />
      </>
    ),
  },
  hoot: {
    from: "#F6CD7E",
    to: "#D4823A",
    ink: "#5E3514",
    draw: (ink) => (
      <>
        <circle cx="14.2" cy="19.5" r="6" fill={LIGHT} />
        <circle cx="25.8" cy="19.5" r="6" fill={LIGHT} />
        <circle cx="15.2" cy="20.2" r="2.6" fill={ink} />
        <circle cx="26.8" cy="20.2" r="2.6" fill={ink} />
        <path d="M18.2 26.5L20 29.6l1.8-3.1z" fill={LIGHT} />
      </>
    ),
  },
  ember: {
    from: "#F8AE72",
    to: "#CC4C3E",
    ink: "#93302A",
    draw: () => (
      <>
        <path
          d="M20.5 7.5c1 5.2 8.3 8.3 8.3 15.5a8.8 8.8 0 0 1-17.6 0c0-4.3 2.2-6.6 4.3-8.7 0 3.2 1.6 4.8 3.2 5.4 0-5.4-1.2-8.6 1.8-12.2z"
          fill={LIGHT}
        />
        <circle cx="20" cy="25" r="3.2" fill="#F5C45E" />
      </>
    ),
  },
  ripple: {
    from: "#96D8EA",
    to: "#3A86B5",
    ink: "#245F86",
    draw: () => (
      <>
        <circle cx="20" cy="20" r="4.4" fill={LIGHT} />
        <circle
          cx="20"
          cy="20"
          r="9.2"
          stroke={LIGHT}
          strokeWidth="2.2"
          fill="none"
          opacity=".75"
        />
        <circle cx="20" cy="20" r="14" stroke={LIGHT} strokeWidth="2.2" fill="none" opacity=".38" />
      </>
    ),
  },
  prism: {
    from: "#CDBCF6",
    to: "#7560C6",
    ink: "#4B3A98",
    draw: (ink) => (
      <>
        <path d="M20 8l12.5 22.5h-25z" fill={LIGHT} strokeLinejoin="round" />
        <path d="M20 8l4.4 22.5h-8.8z" fill={ink} opacity=".16" />
      </>
    ),
  },
  cloud: {
    from: "#A4CDF2",
    to: "#5487CC",
    ink: "#355E9B",
    draw: () => (
      <>
        <circle cx="13" cy="13" r="2.6" fill="#F8E6BC" />
        <path
          d="M13.5 28a5.3 5.3 0 0 1-.4-10.6 7.4 7.4 0 0 1 14.2-1.9A6.3 6.3 0 0 1 27.4 28z"
          fill={LIGHT}
        />
      </>
    ),
  },
  bean: {
    from: "#E8BEF2",
    to: "#9B60BF",
    ink: "#4A2462",
    draw: (ink) => (
      <>
        <ellipse cx="15" cy="18" rx="1.9" ry="2.6" fill={ink} />
        <ellipse cx="25" cy="18" rx="1.9" ry="2.6" fill={ink} />
        <path
          d="M14.2 24c3.2 3.6 8.4 3.6 11.6 0"
          stroke={ink}
          strokeWidth="2.3"
          strokeLinecap="round"
          fill="none"
        />
        <circle cx="11.5" cy="23" r="2" fill="#F7A6C3" opacity=".7" />
        <circle cx="28.5" cy="23" r="2" fill="#F7A6C3" opacity=".7" />
      </>
    ),
  },
  honey: {
    from: "#FFDC90",
    to: "#DE9A35",
    ink: "#9A6215",
    draw: (ink) => (
      <>
        <path d="M20 8.5l10 5.8v11.4L20 31.5l-10-5.8V14.3z" fill={LIGHT} strokeLinejoin="round" />
        <path d="M20 15.2l4.2 2.4v4.8L20 24.8l-4.2-2.4v-4.8z" fill={ink} opacity=".35" />
      </>
    ),
  },
  kite: {
    from: "#A2E3D2",
    to: "#3A9693",
    ink: "#256B69",
    draw: (ink) => (
      <>
        <path d="M20 6.5l9.5 13.5L20 33.5 10.5 20z" fill={LIGHT} />
        <path d="M20 6.5v27M10.5 20h19" stroke={ink} strokeWidth="1.4" opacity=".3" />
      </>
    ),
  },
};

/** One drawn avatar, filling its box (give it a size: `size-5`, `size-7`…). */
export function BotAvatarArt(props: {
  readonly name: BotAvatarName;
  readonly className?: string | undefined;
  /** Its name for a screen reader; decorative when absent. */
  readonly label?: string | undefined;
}) {
  const id = useId();
  const art = ART[props.name];
  const fill = `${id}-fill`;
  const shine = `${id}-shine`;
  return (
    <svg
      viewBox="0 0 40 40"
      className={cn("shrink-0 rounded-full", props.className)}
      role={props.label ? "img" : undefined}
      aria-label={props.label}
      aria-hidden={props.label ? undefined : true}
      data-avatar={props.name}
      data-testid="bot-avatar-art"
    >
      <defs>
        <linearGradient id={fill} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={art.from} />
          <stop offset="1" stopColor={art.to} />
        </linearGradient>
        <radialGradient id={shine} cx=".3" cy=".22" r=".7">
          <stop offset="0" stopColor="#fff" stopOpacity=".32" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle cx="20" cy="20" r="20" fill={`url(#${fill})`} />
      <circle cx="20" cy="20" r="20" fill={`url(#${shine})`} />
      {art.draw(art.ink)}
      <circle cx="20" cy="20" r="19.5" fill="none" stroke="#000" strokeOpacity=".08" />
    </svg>
  );
}
