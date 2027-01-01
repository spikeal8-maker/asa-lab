import type { ComponentProps } from 'react';
import { rangeSockets, socketReading } from '@asa-lab/robotics/document';
import type { StudioInstruments } from './RobotAssemblyPanel';
import { studioArmConfig } from './studio-arm-config';
import { readArmSensor } from './studio-arm-sensors';
import { lineInstrument, hasStudioPusher } from './use-mechanical-playback';

export type LiveInstruments = ComponentProps<typeof StudioInstruments>;
export function connectedPorts({ world, assembly }: LiveInstruments) {
  const model = assembly?.selected;
  const rover = model === 'round' || model === 'user' ? assembly?.rovers?.[model] : undefined;
  return [
    ...(rover?.parts?.sensor === null ? [] : [1]),
    ...rangeSockets(world, assembly)
      .filter((m) => m.enabled)
      .map((m) => m.port),
  ];
}

export function liftAvailable(assembly: LiveInstruments['assembly']) {
  const model = assembly?.selected;
  return (
    model === 'ev3' ||
    ((model === 'user' || model === 'round') && assembly?.rovers?.[model]?.liftKit === 'gripper')
  );
}

export function pusherAvailable({ world, assembly }: LiveInstruments) {
  return !!assembly && hasStudioPusher({ world, studioAssembly: assembly });
}
const number = (n: number) => Number(n.toFixed(1)).toLocaleString('ru');
const yes = (b: boolean) => (b ? 'Да' : 'Нет');
// Read only on request, from the same world snapshot and instruments as the side panel.
export function sampleInstrument(
  { state, world, distance, assembly }: LiveInstruments,
  type: string,
  field: (key: string) => string,
  rear: number,
) {
  const model = assembly?.selected;
  const arm =
    model === 'arm-parallel' || model === 'arm-articulated' || model === 'arm-articulated-long'
      ? studioArmConfig(model, assembly?.arms[model])
      : undefined;
  const motor = state.drive?.[field('MOTOR') === 'RIGHT' ? 'right' : 'left'];
  if (type.startsWith('lesson_lift_') && !liftAvailable(assembly)) return 'Подъёмник не установлен';
  const lift = state.drive?.lift;
  switch (type) {
    case 'lesson_color': {
      if (!arm?.sensors.color) return 'Датчик отключён';
      const tint = readArmSensor(world, state, arm, 'color');
      return tint.cm === 999 ? 'Вне поля' : String(tint.rgb['RGB'.indexOf(field('CHANNEL'))]);
    }
    case 'lesson_range':
    case 'lesson_distance': {
      if (arm) {
        if (!arm.sensors.distance) return 'Датчик отключён';
        const near = readArmSensor(world, state, arm, 'distance');
        return near.cm === 999 ? 'Нет эха' : number(near.cm) + ' см';
      }
      const port = Number(field('PORT') || 1);
      const mount = rangeSockets(world, assembly).find((item) => item.port === port);
      const range =
        port === 1 ? distance : mount?.enabled ? socketReading(world, mount, state) : undefined;
      const label = 'Д' + port + ' · ';
      if (!range || !connectedPorts({ world, assembly, state, distance }).includes(port))
        return label + 'отключён';
      return (
        label +
        (range.status === 'ok'
          ? number(range.distanceMeters * 100) + ' см'
          : range.status === 'invalid'
            ? 'Недоступен'
            : 'Нет эха')
      );
    }
    case 'lesson_mark':
    case 'lesson_ev3_color':
    case 'lesson_line':
    case 'lesson_reflectance': {
      const reading =
        assembly &&
        lineInstrument(
          assembly,
          state.pose,
          world.field,
          Number(field('INDEX') || 0),
          state.chassis,
          rear,
        );
      if (!reading) return 'Датчик отключён';
      if (type === 'lesson_ev3_color') return reading.color ?? 'Вне поля';
      if (type === 'lesson_mark') return yes(reading.mark);
      return (
        reading.port + ' · ' + (type === 'lesson_line' ? yes(reading.level < 512) : reading.level)
      );
    }
    case 'lesson_motor_angle':
      return number((motor?.turns ?? 0) * 360) + '°';
    case 'lesson_motor_rpm':
      return number(motor?.rpm ?? 0) + ' об/мин';
    case 'lesson_motor_turns':
      return number(motor?.turns ?? 0) + ' об.';
    case 'lesson_servo_read':
      return pusherAvailable({ world, assembly, state, distance })
        ? number(assembly?.rovers?.user?.servoAngle ?? 0) + '°'
        : 'Толкатель отключён';
    case 'lesson_lift_blocked':
      return yes(!!lift?.blocked);
    case 'lesson_lift_angle':
      return number(lift?.degrees ?? 105) + (model === 'ev3' ? '°' : ' мм');
    case 'lesson_lift_load':
      return number((lift?.loadKg ?? 0) * 1000) + ' г';
    default:
      return undefined;
  }
}
