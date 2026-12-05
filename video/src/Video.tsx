import { AbsoluteFill, Sequence } from 'remotion';
import { IntroScene }      from './scenes/Intro';
import { StatsScene }      from './scenes/Stats';
import { DashboardScene }  from './scenes/Dashboard';
import { NewListingScene } from './scenes/NewListing';
import { ReviewScene }     from './scenes/Review';
import { GoLiveScene }     from './scenes/GoLive';
import { CTAScene }        from './scenes/CTA';

export const OVERLAP = 18;

interface SceneDef {
  Scene: React.FC<{ durationInFrames: number }>;
  duration: number;
}

export const SCENES: SceneDef[] = [
  { Scene: IntroScene,      duration: 120 },
  { Scene: StatsScene,      duration: 105 },
  { Scene: DashboardScene,  duration: 135 },
  { Scene: NewListingScene, duration: 135 },
  { Scene: ReviewScene,     duration: 135 },
  { Scene: GoLiveScene,     duration: 135 },
  { Scene: CTAScene,        duration: 105 },
];

function buildStarts(scenes: SceneDef[], overlap: number): number[] {
  const starts: number[] = [];
  let t = 0;
  for (const s of scenes) {
    starts.push(t);
    t += s.duration - overlap;
  }
  return starts;
}

export const SCENE_STARTS = buildStarts(SCENES, OVERLAP);
export const TOTAL_FRAMES =
  SCENE_STARTS[SCENE_STARTS.length - 1] + SCENES[SCENES.length - 1].duration;

export const StarlineVideo: React.FC = () => (
  <AbsoluteFill>
    {SCENES.map(({ Scene, duration }, i) => (
      <Sequence key={i} from={SCENE_STARTS[i]} durationInFrames={duration}>
        <Scene durationInFrames={duration} />
      </Sequence>
    ))}
  </AbsoluteFill>
);
