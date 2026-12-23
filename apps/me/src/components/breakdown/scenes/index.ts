import type { ComponentType } from "react";
import type { BreakdownView } from "@/lib/breakdown/view";
import type { SceneProps } from "../scene";
import { BestieScene } from "./bestie/bestie-scene";
import { CountScene } from "./count/count-scene";
import { FinaleScene } from "./finale/finale-scene";
import { HomeScene } from "./home/home-scene";
import { LedScene } from "./led/led-scene";
import { OrbitScene } from "./orbit/orbit-scene";
import { RidgelineScene } from "./ridgeline/ridgeline-scene";
import { RingScene } from "./ring/ring-scene";
import { RoamScene } from "./roam/roam-scene";
import { TrophiesScene } from "./trophies/trophies-scene";
import { VersusScene } from "./versus/versus-scene";

export type SceneId =
  | "count"
  | "ring"
  | "ridgeline"
  | "roam"
  | "home"
  | "orbit"
  | "bestie"
  | "led"
  | "trophies"
  | "versus"
  | "finale";

export interface SceneDef {
  id: SceneId;
  /** Read out for the progress bar. */
  label: string;
  Scene: ComponentType<SceneProps>;
  /** Left out of a man's story when this says no. Shown when absent. */
  available?: (data: BreakdownView) => boolean;
}

/** The story, in the order it is told. */
export const SCENES: SceneDef[] = [
  { id: "count", label: "Your posts", Scene: CountScene },
  { id: "ring", label: "Your year", Scene: RingScene },
  { id: "ridgeline", label: "Your rhythm", Scene: RidgelineScene },
  {
    id: "roam",
    label: "Where you roamed",
    Scene: RoamScene,
    // A map of one flag says nothing a later scene does not
    available: (data) => data.map.aos.length >= 2,
  },
  { id: "home", label: "Your home AO", Scene: HomeScene },
  {
    id: "orbit",
    label: "The men you posted with",
    Scene: OrbitScene,
    available: (data) => data.crew.top.length >= 3,
  },
  {
    id: "bestie",
    label: "Your bestie",
    Scene: BestieScene,
    // Only when one man stands clear of the rest: a tie would be a coin toss
    available: (data) => data.crew.bestieClear,
  },
  { id: "led", label: "Leading", Scene: LedScene },
  { id: "trophies", label: "Your trophies", Scene: TrophiesScene },
  { id: "versus", label: "This year and last", Scene: VersusScene },
  { id: "finale", label: "Your year, in one card", Scene: FinaleScene },
];

/** The scenes his year has something to say in, in order. */
export function scenesFor(data: BreakdownView): SceneDef[] {
  return SCENES.filter((scene) => scene.available?.(data) ?? true);
}
