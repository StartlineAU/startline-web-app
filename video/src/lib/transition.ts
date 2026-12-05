import { interpolate, spring } from 'remotion';
import { CLAMP } from './colors';

export function useSceneTransition(
  frame: number,
  fps: number,
  durationInFrames: number,
  overlap = 18,
) {
  const enterSpring = spring({
    fps,
    frame,
    config: { damping: 300, stiffness: 520, mass: 0.42 },
    durationInFrames: overlap,
  });

  const enterX       = interpolate(enterSpring, [0, 1], [72, 0]);
  const enterOpacity = interpolate(enterSpring, [0, 1], [0, 1]);
  const enterScale   = interpolate(enterSpring, [0, 1], [0.97, 1]);

  const exitStart = durationInFrames - overlap;
  const exitP = interpolate(frame, [exitStart, durationInFrames], [0, 1], CLAMP);
  const exitEased = exitP * exitP;

  const exitX       = interpolate(exitEased, [0, 1], [0, -52]);
  const exitOpacity = interpolate(exitEased, [0, 1], [1, 0]);
  const exitScale   = interpolate(exitEased, [0, 1], [1, 1.015]);

  return {
    translateX: enterX + exitX,
    opacity:    Math.min(enterOpacity, exitOpacity),
    scale:      enterScale * exitScale,
  };
}

export function fadeUp(
  frame: number,
  fps: number,
  delay = 0,
  distance = 28,
) {
  const s = spring({
    fps,
    frame: frame - delay,
    config: { damping: 260, stiffness: 340, mass: 0.55 },
    durationInFrames: 22,
  });
  return {
    opacity:    interpolate(s, [0, 1], [0, 1]),
    translateY: interpolate(s, [0, 1], [distance, 0]),
  };
}

export function fadeIn(frame: number, fps: number, delay = 0) {
  const s = spring({
    fps,
    frame: frame - delay,
    config: { damping: 200, stiffness: 280, mass: 0.6 },
    durationInFrames: 20,
  });
  return { opacity: interpolate(s, [0, 1], [0, 1]) };
}

export function scaleIn(frame: number, fps: number, delay = 0) {
  const s = spring({
    fps,
    frame: frame - delay,
    config: { damping: 260, stiffness: 400, mass: 0.5 },
    durationInFrames: 20,
  });
  return {
    scale:   interpolate(s, [0, 1], [0.88, 1]),
    opacity: interpolate(s, [0, 1], [0, 1]),
  };
}

export function countUp(
  frame: number,
  target: number,
  startFrame: number,
  endFrame: number,
) {
  const p = interpolate(frame, [startFrame, endFrame], [0, 1], CLAMP);
  const eased = 1 - Math.pow(1 - p, 3);
  return Math.round(eased * target);
}
