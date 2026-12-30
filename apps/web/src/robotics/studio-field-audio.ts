import { useEffect, useRef, useState } from 'react';
import type { RoboticsWorldState } from './world';

const unit = (value: number) => Math.min(1, Math.max(0, value));

function fieldSound() {
  const ctx = new AudioContext();
  const master = ctx.createGain();
  master.gain.value = 0.16;
  master.connect(ctx.destination);
  const motor = ctx.createOscillator(),
    gain = ctx.createGain();
  motor.type = 'triangle';
  gain.gain.value = 0;
  motor.connect(gain).connect(master);
  motor.start();

  // Share one short noise buffer. Sources and filters live only while a
  // contact is audible, and are disconnected immediately on pause/reset.
  const noise = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * 0.1), ctx.sampleRate);
  const data = noise.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  const active = new Set<AudioScheduledSourceNode>();
  function play(
    source: AudioScheduledSourceNode,
    level: number,
    duration: number,
    filter?: BiquadFilterNode,
  ) {
    const envelope = ctx.createGain(),
      now = ctx.currentTime;
    envelope.gain.setValueAtTime(level, now);
    envelope.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    (filter ? source.connect(filter) : source).connect(envelope).connect(master);
    active.add(source);
    source.onended = () => {
      active.delete(source);
      source.disconnect();
      filter?.disconnect();
      envelope.disconnect();
    };
    source.start(now);
    source.stop(now + duration);
  }
  function contact(impact: boolean, level: number) {
    const source = ctx.createBufferSource(),
      filter = ctx.createBiquadFilter();
    source.buffer = noise;
    filter.type = 'lowpass';
    filter.frequency.value = impact ? 1400 : 650;
    play(source, level, impact ? 0.055 : 0.1, filter);
  }

  let time: number | undefined,
    finished = false;
  let lastImpact = -Infinity,
    lastSlide = -Infinity;
  function mute() {
    gain.gain.cancelScheduledValues(ctx.currentTime);
    gain.gain.setValueAtTime(0, ctx.currentTime);
    for (const source of active) {
      source.stop(ctx.currentTime);
      source.disconnect();
    }
    active.clear();
    time = undefined;
    lastImpact = lastSlide = -Infinity;
  }

  function update(state: RoboticsWorldState, run: boolean) {
    const at = state.atMicroseconds;
    const finish = state.course?.finishedAt != null;
    if (!run || document.hidden || (time !== undefined && at < time)) {
      mute();
      finished = finish;
      return;
    }
    const now = ctx.currentTime;
    const wheels = state.drive;
    const rotation =
      (Math.abs(wheels?.left.rpm ?? state.leftRpm) +
        Math.abs(wheels?.right.rpm ?? state.rightRpm)) /
      320;
    const joints = state.joints ?? [];
    const speed = unit(Math.max(rotation, ...joints.map((j) => Math.abs(j.rate) / 210)));
    const effort = unit(
      Math.max(
        wheels?.left.utilization ?? 0,
        wheels?.right.utilization ?? 0,
        ...joints.map((j) => Math.abs(j.powerW) / 2),
      ),
    );
    const stalled = wheels?.left.stalled || wheels?.right.stalled || joints.some((j) => j.blocked);
    // Shaft speed sets pitch. Under load the motor sounds fuller, while a
    // blocked motor gives only a low hum and a stopped drive stays silent.
    motor.frequency.setTargetAtTime(75 + speed * 115, now, 0.05);
    gain.gain.setTargetAtTime(
      0.11 * unit(speed * (1 + 0.25 * effort) + (stalled ? 0.12 * effort : 0)),
      now,
      0.02,
    );

    if (time !== undefined && at > time) {
      const { impact, slide } = state.contactAudio ?? {};
      if (impact && impact.atMicroseconds > time && now - lastImpact >= 0.045) {
        contact(true, 0.32 * unit(Math.sqrt(impact.energyJ / 0.025)));
        lastImpact = now;
      }
      const sliding = slide && slide.atMicroseconds > time ? slide.powerW : 0;
      // Tyre friction is resolved by the drivetrain, separately from
      // Cannon's friction equations. Include only loaded slipping wheels.
      let scrub = 0;
      if (wheels)
        for (const axle of wheels.axles ?? [wheels])
          for (const w of [axle.left, axle.right]) {
            if (!w.contact) continue;
            if (w.slipping) scrub += Math.abs((w.forceN ?? 0) * (w.slipMetersPerSecond ?? 0));
            if (w.lateralSliding) scrub += Math.abs(w.lateralForceN ?? 0) * 0.03;
          }
      if (sliding + scrub > 0.001 && now - lastSlide >= 0.075) {
        contact(false, 0.19 * unit(Math.sqrt((sliding + scrub) / 0.3)));
        lastSlide = now;
      }
      if (finish && !finished) {
        const blip = ctx.createOscillator();
        blip.frequency.setValueAtTime(580, now);
        blip.frequency.exponentialRampToValueAtTime(1120, now + 0.13);
        play(blip, 0.025 / 0.16, 0.28);
      }
    }
    finished = finish;
    time = at;
  }
  return {
    update,
    mute,
    enable: () => ctx.resume(),
    close() {
      mute();
      motor.stop();
      motor.disconnect();
      gain.disconnect();
      master.disconnect();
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
