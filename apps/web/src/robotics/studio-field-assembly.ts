import {
  bindWheelPivots,
  mountAxles,
  platformSettings,
  driveLayout,
  type AxleSamples,
} from './studio-axles';
import { poseWarehouseLift } from './studio-warehouse-lift';
import { EV3_PARK_ANGLE } from './studio-ev3-preview';
import { studioRobotGeometry, type StudioAssemblyDocument } from '@asa-lab/robotics/document';
import { Group, InstancedMesh, Matrix4, Vector3 } from 'three';
import { attachFittings } from './studio-fittings';
import { disposeStudioModel } from './studio-model-resources';

const studioToField = new Matrix4().makeBasis(
  new Vector3(0, -1, 0),
  new Vector3(0, 0, 1),
  new Vector3(-1, 0, 0),
);
const ev3ToField = new Matrix4().makeBasis(
  new Vector3(0, 1, 0),
  new Vector3(0, 0, 1),
  new Vector3(1, 0, 0),
);
const ev3Axle = new Vector3(0, 1, 0);
type Spin = (
  left: number,
  right: number,
  lift?: number,
  samples?: AxleSamples,
  gap?: number,
) => void;
interface Template {
  model: Group;
  release?: () => void;
  pose?: (instance: Group, assembly: StudioAssemblyDocument) => void;
  bind?: (instance: Group) => Spin;
}

export function studioFieldKey(assembly: StudioAssemblyDocument): string {
  const { selected } = assembly;
  if (selected === 'ev3') return assembly.ev3S2 === false ? 'ev3-single' : selected;
  if (selected === 'user' || selected === 'round') {
    // Exploding the inspector never changes the assembled field model.
    const options = { ...assembly.rovers?.[selected] };
    delete options.explode;
    delete options.calibration;
    // Once the articulated SG90 is mounted, its angle is a pose, not a new mesh.
    if (selected === 'user' && options.servoAngle !== undefined) options.servoAngle = 0;
    return selected + (assembly.garage?.active ?? '') + JSON.stringify(options);
  }
  const arm = assembly.arms[selected];
  return selected + JSON.stringify([arm?.tool, arm?.sensors]);
}

/** Untouched preset geometry is available as fitted CAD with progressively
 * loaded detail. A real part edit must use the exact constructor assembly. */
export function usesPresetCad(assembly: StudioAssemblyDocument): boolean {
  const { selected } = assembly;
  return (
    (selected === 'user' || selected === 'round') &&
    !Object.keys(assembly.rovers?.[selected] ?? {}).some(
      (key) => key !== 'explode' && key !== 'calibration',
    )
  );
}

async function buildTemplate(assembly: StudioAssemblyDocument): Promise<Template> {
  const { selected } = assembly;
  if (selected === 'ev3') {
    const { acquireStudioEv3, ev3WheelNames, poseStudioEv3Lift } =
      await import('./studio-ev3-model');
    const lease = acquireStudioEv3();
    let model: Group;
    try {
      model = (await lease.ready).clone(true);
      poseStudioEv3Lift(model, EV3_PARK_ANGLE);
      const s2 = model.getObjectByName('S2');
      if (s2) s2.visible = assembly.ev3S2 !== false;
      model.applyMatrix4(ev3ToField);
    } catch (error) {
      lease.release();
      throw error;
    }
    return {
      model,
      release: lease.release,
      bind(instance) {
        const wheels = ev3WheelNames.map((name) => {
          const pivot = instance.getObjectByName(name);
          if (!pivot) throw new Error('В модели EV3 отсутствует колесо.');
          return { pivot, rest: pivot.quaternion.clone() };
        });
        let lastLift = EV3_PARK_ANGLE;
        return (left, right, lift = EV3_PARK_ANGLE) => {
          if (lift !== lastLift) {
            poseStudioEv3Lift(instance, lift);
            lastLift = lift;
          }
          wheels.forEach(({ pivot, rest }, i) => {
            pivot.quaternion.copy(rest);
            pivot.rotateOnAxis(ev3Axle, i === 0 ? left : -right);
          });
        };
      },
    };
  }
  if (selected === 'user' || selected === 'round') {
    const { bakeStudioRover } = await import('./studio-rover');
    const settings = { ...assembly.rovers?.[selected] };
    delete settings.fittings;
    const model = await bakeStudioRover(selected, platformSettings(settings));
    mountAxles(model, driveLayout(selected, settings));
    // The batcher retains the native hinge with its own local transform.
    model.applyMatrix4(studioToField);
    const wheel = (root: Group, slot: string) =>
      root.children.find((part) => part.userData.slot === slot)?.getObjectByName('spin');
    const leftWheel = wheel(model, 'wheelLeft');
    const rightWheel = wheel(model, 'wheelRight');
    if (leftWheel && rightWheel) {
      const axle = leftWheel
        .getWorldPosition(new Vector3())
        .add(rightWheel.getWorldPosition(new Vector3()))
        .multiplyScalar(0.5);
      model.position.x -= axle.x;
      model.position.y -= axle.y;
    }
    return {
      model,
      pose(instance, current) {
        const hinge = instance.getObjectByName('servo-hinge');
        if (hinge)
          hinge.rotation.y = (((current.rovers?.user?.servoAngle ?? 0) - 90) * Math.PI) / 180;
      },
      bind(instance) {
        const rotate = bindWheelPivots(instance);
        const module = instance.getObjectByName('warehouse-lift');
        return (left, right, lift, samples, gap) => {
          rotate(left, right, samples);
          if (module) poseWarehouseLift(module, lift, gap);
        };
      },
    };
  }
  const [{ createManipulatorModel }, { studioArmConfig }] = await Promise.all([
    import('./studio-arm-model.js'),
    import('./studio-arm-config'),
  ]);
  const manipulator = studioArmConfig(selected, assembly.arms[selected]);
  const arm = createManipulatorModel({ manipulator }, { decorative: false });
  const model = arm.group;
  model.applyMatrix4(studioToField);
  let pose = assembly.arms[selected];
  let applied = manipulator;
  return {
    model,
    pose(instance, current) {
      // Only the joint frames move. A different tool or sensor layout has a different key.
      const next = current.arms[selected];
      if (next !== pose) {
        applied = studioArmConfig(selected, next);
        arm.update({ robot: { manipulator: applied } });
        pose = next;
      }
      for (const [index, frame] of model.children.entries()) {
        const joint = instance.children[index]!;
        joint.position.copy(frame.position);
        joint.quaternion.copy(frame.quaternion);
      }
      instance.userData.armAngles = applied.angles;
    },
  };
}

function disposeTemplate({ model, release }: Template) {
  if (release) release();
  else disposeStudioModel(model);
}

type Robot = ReturnType<typeof studioRobotGeometry>;

/** Arduino can override the constructor's calibration. The field positions a
 * private clone about the axle, whereas the inspector edits a live chassis in
 * native axes (X across, Y up, −Z forward). Restore its transforms before the
 * next native edit, or repeated selections would apply the calibration twice. */
export function fitRover(
  instance: Group,
  assembly: StudioAssemblyDocument,
  robot: Robot,
  inspectorAxle?: { x: number; z: number },
) {
  const nominal = studioRobotGeometry(assembly);
  if ((Object.keys(nominal) as (keyof Robot)[]).every((key) => nominal[key] === robot[key])) return;
  const width = robot.bodyWidthMeters / nominal.bodyWidthMeters;
  const length = robot.bodyLengthMeters / nominal.bodyLengthMeters;
  const radius = robot.wheelRadiusMeters / nominal.wheelRadiusMeters;
  const scale = new Vector3(width, radius, length);
  const saved = inspectorAxle
    ? instance.children.map((part) => ({
        part,
        position: part.position.clone(),
        scale: part.scale.clone(),
        rotation: part.quaternion.clone(),
      }))
    : undefined;
  const axleX = (inspectorAxle?.x ?? instance.position.y) * width;
  const axleZ = (inspectorAxle?.z ?? instance.position.x) * length;
  if (!inspectorAxle) {
    instance.position.x = axleZ;
    instance.position.y = axleX;
  }
  for (const part of instance.children) {
    const slot = part.userData.slot;
    part.position.multiply(scale);
    // The rack origin lies on the wheel axle. Only its mounting datum
    // follows the resized carrier. Jaw opening and lift travel are in SI.
    if (slot === 'warehouse-lift') continue;
    if (slot === 'wheelLeft' || slot === 'wheelRight') {
      const side = slot === 'wheelLeft' ? -1 : 1;
      part.position.x = axleX + (side * robot.wheelTrackMeters) / 2;
      part.scale.set(robot.wheelWidthMeters / nominal.wheelWidthMeters, radius, radius);
    } else if (slot === 'sensor') {
      // Optical face sits 12.5 mm ahead of the bracket pivot. Preserve the
      // physical transducer dimensions, even for a non-uniform chassis resize.
      const yaw = robot.sensorHeadingRadians;
      part.rotation.y = yaw;
      part.position.x = axleX - robot.sensorLateralMeters + 0.0125 * Math.sin(yaw);
      part.position.z = axleZ - robot.sensorForwardMeters + 0.0125 * Math.cos(yaw);
    } else {
      if (slot === 'motorLeft' || slot === 'motorRight') {
        const side = slot === 'motorLeft' ? -1 : 1;
        const inner = (robot.wheelTrackMeters - robot.wheelWidthMeters) / 2;
        const original = (nominal.wheelTrackMeters - nominal.wheelWidthMeters) / 2;
        part.position.x += side * (inner - original * width);
      }
      part.scale.multiply(scale);
    }
  }
  if (!saved) return;
  return () => {
    for (const { part, position, scale, rotation } of saved) {
      part.position.copy(position);
      part.scale.copy(scale);
      part.quaternion.copy(rotation);
    }
  };
}

type Entry = { template: Promise<Template>; users: number; retired: boolean };
const templates = new Map<string, Entry>();

/** One build per selected design, independent transforms per view. A synchronous
 * scene replacement may reacquire the same resources before the microtask runs. */
export function acquireStudioFieldAssembly(assembly: StudioAssemblyDocument, robot?: Robot) {
  // The observer needs a new instance per edit. Only its M3 group is private,
  // so all observers can reuse the same expensive plate, motors and outlines.
  const id = assembly.selected;
  const settings = id === 'round' || id === 'user' ? assembly.rovers?.[id] : undefined;
  const fittings = settings?.fittings;
  const base = { ...settings };
  delete base.fittings;
  const key = studioFieldKey(settings ? { ...assembly, rovers: { [id]: base } } : assembly);
  const entry = templates.get(key) ?? {
    template: buildTemplate(assembly),
    users: 0,
    retired: false,
  };
  templates.set(key, entry);
  entry.users++;
  let released = false;
  let instance: Group | undefined;
  const owned: Group[] = [];
  const ready = entry.template
    .then(({ model, bind, pose }) => {
      if (released) return;
      instance = model.clone(true);
      if (fittings?.length) {
        const plate = instance.children.find((child) => child.userData.slot === 'chassis');
        if (plate instanceof Group) {
          // attachFittings measures the deck in constructor coordinates (Y up).
          const native = new Group();
          native.add(plate);
          const slots = new Map([['chassis', plate]]);
          attachFittings(native, slots, fittings);
          instance.add(plate);
          for (const [name, part] of slots)
            if (name !== 'chassis') {
              owned.push(part);
              instance.add(part);
            }
        }
      }
      if (robot && (assembly.selected === 'user' || assembly.selected === 'round'))
        fitRover(instance, assembly, robot);
      if (assembly.selected === 'user') pose?.(instance, assembly);
      return { model: instance, spin: bind?.(instance), pose: pose?.bind(null, instance) };
    })
    .catch((error: unknown) => {
      if (templates.get(key) === entry) templates.delete(key);
      throw error;
    });
  return {
    ready,
    release() {
      if (released) return;
      released = true;
      instance?.traverse((node) => {
        if (node instanceof InstancedMesh) node.dispose();
      });
      if (owned.length) {
        const retired = new Group();
        retired.add(...owned);
        disposeStudioModel(retired);
        owned.length = 0;
      }
      instance = undefined;
      if (--entry.users !== 0) return;
      queueMicrotask(() => {
        if (entry.users || entry.retired) return;
        entry.retired = true;
        if (templates.get(key) === entry) templates.delete(key);
        void entry.template.then(disposeTemplate, () => {});
      });
    },
  };
}
