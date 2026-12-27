import { useEffect, useRef, useState } from 'react';
import type { RoboticsWorldState } from './world';

function fieldSound() {
  const ctx = new AudioContext();
  const motor = ctx.createOscillator(),
    gain = ctx.createGain();
  motor.type = 'triangle';
  gain.gain.value = 0;
  motor.connect(gain).connect(ctx.destination);
  motor.start();
  let time = 0,
    finished = false;
  function mute() {
    gain.gain.setTargetAtTime(0, ctx.currentTime, 0.015);
  }
  function update(state: RoboticsWorldState, run: boolean) {
    if (!run || document.hidden) {
      mute();
      finished = state.course?.finishedAt != null;
      return;
    }
    const speed = Math.min(
      1,
      (Math.abs(state.drive?.left.rpm ?? state.leftRpm) +
        Math.abs(state.drive?.right.rpm ?? state.rightRpm)) /
        320,
    );
    motor.frequency.setTargetAtTime(72 + speed * 120, ctx.currentTime, 0.05);
    gain.gain.setTargetAtTime(0.016 * speed, ctx.currentTime, 0.02);
    const finish = state.course?.finishedAt != null;
    if (finish && !finished && state.atMicroseconds >= time) {
      const blip = ctx.createOscillator(),
        envelope = ctx.createGain();
      const now = ctx.currentTime;
      blip.frequency.setValueAtTime(580, now);
      blip.frequency.exponentialRampToValueAtTime(1120, now + 0.13);
      envelope.gain.setValueAtTime(0.025, now);
      envelope.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);
      blip.connect(envelope).connect(ctx.destination);
      blip.start(now);
      blip.stop(now + 0.3);
      blip.onended = () => {
        blip.disconnect();
        envelope.disconnect();
      };
    }
    finished = finish;
    time = state.atMicroseconds;
  }
  return {
    update,
    mute,
    enable: () => ctx.resume(),
    close() {
      motor.stop();
      motor.disconnect();
      gain.disconnect();
      void ctx.close().catch(() => {});
    },
  };
}

// Create audio from the checkbox gesture only, never on tab entry or load.
export function useFieldAudio(
  state: RoboticsWorldState,
  running: boolean,
  fail: (message: string) => void,
) {
  const audio = useRef<ReturnType<typeof fieldSound>>();
  const [enabled, set] = useState(false);
  useEffect(() => {
    const mute = () => audio.current?.mute();
    document.addEventListener('visibilitychange', mute);
    return () => {
      document.removeEventListener('visibilitychange', mute);
      audio.current?.close();
      audio.current = undefined;
    };
  }, []);
  useEffect(() => {
    audio.current?.update(state, running);
  }, [state, running, enabled]);
  function setEnabled(on: boolean) {
    audio.current?.close();
    audio.current = undefined;
    set(false);
    if (!on) return;
    const message = 'Браузер не разрешил включить звук.';
    try {
      const current = fieldSound();
      audio.current = current;
      set(true);
      void current.enable().catch(() => {
        if (audio.current === current) {
          setEnabled(false);
          fail(message);
        }
      });
    } catch {
      fail(message);
    }
  }
  return { enabled, setEnabled };
}
