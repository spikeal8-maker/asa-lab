import { studioAxis, studioCourse, labHeading } from './studio-field-frame';
import {
  supportBottom,
  bodyExtents,
  isRoboticsWorldV3,
  terrainBottom,
  setRoboticsPhysicsMode,
  ROBOTICS_BALL_LIMITS,
  ROBOTICS_BODY_LIMITS,
  fieldSurface,
  objectInertiaFactor,
  type RoboticsBall,
  type RoboticsBody,
  type RoboticsFloorMark,
  type RoboticsFieldDecoration,
  type RoboticsObjectKey,
  type RoboticsRectObstacle,
  type RoboticsWorldDocument,
} from '@asa-lab/robotics/world-document';
import { parseRoboticsWorldDocument } from './world';
import { translateRoboticsObject } from '@asa-lab/robotics/world-authoring';
import { editableDimensions, fieldMaterialMass } from './studio-field-handles';
import { RoboticsNumberField } from './RoboticsNumberField';
import {
  FIELD_CATALOG,
  buildCatalogBall,
  buildCatalogBody,
  BALL_PRESETS,
  CAN_PRESETS,
  CAN_FILL_PRESETS,
  CUBE_PRESETS,
  applyBallPreset,
  applyCanPreset,
  applyCubePreset,
  type BallPresetId,
  type CanPresetId,
  type CanFillId,
  type CubePresetId,
} from './field-object-presets';

const degrees = (radians: number) => (radians * 180) / Math.PI;
const format = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 });
const materialNames = {
  plastic: 'Пластик / PLA',
  pvc: 'ПВХ',
  ceramic: 'Керамика',
  felt: 'Войлок',
  rubber: 'Резина',
  foam: 'Вспененный полимер',
  wood: 'Дерево',
  aluminium: 'Алюминий',
  clay: 'Керамический кирпич',
  paper: 'Картон',
};
const radians = (degrees: number) => (degrees * Math.PI) / 180;

export type FieldAngles = Required<
  Pick<RoboticsBody, 'headingRadians' | 'tiltXRadians' | 'tiltYRadians'>
>;
type PhysicalItem = RoboticsBody | RoboticsBall | RoboticsRectObstacle;

export function fieldAngles(item: Partial<FieldAngles>): FieldAngles {
  return {
    headingRadians: item.headingRadians ?? 0,
    tiltXRadians: item.tiltXRadians ?? 0,
    tiltYRadians: item.tiltYRadians ?? 0,
  };
}

// A single commit keeps the whole rotation and the supported stack in one undo step.
export function orientFieldObject(
  world: RoboticsWorldDocument,
  body: PhysicalItem,
  angles: FieldAngles,
  onCommit: (world: RoboticsWorldDocument) => boolean,
) {
  if (body.editLocked || !isRoboticsWorldV3(world)) return false;
  const next =
    angles.tiltXRadians || angles.tiltYRadians ? setRoboticsPhysicsMode(world, 'spatial') : world;
  if (!('kind' in body)) {
    const field = next.field;
    return onCommit({
      ...next,
      field:
        'radiusMeters' in body
          ? {
              ...field,
              balls: field.balls.map((b) => (b.id === body.id ? { ...b, ...angles } : b)),
            }
          : {
              ...field,
              obstacles: field.obstacles.map((w) => (w.id === body.id ? { ...w, ...angles } : w)),
            },
    });
  }
  const bottom = (item: RoboticsBody | RoboticsBall) =>
    item.baseHeightMeters ?? terrainBottom(world.field.obstacles, item);
  const changed = { ...body, ...angles };
  const under = next.field.bodies.find(
    (s) =>
      s.id !== body.id &&
      s.xMeters === body.xMeters &&
      s.yMeters === body.yMeters &&
      Math.abs(supportBottom(s, bottom(s), body) - bottom(body)) < 1e-7,
  );
  if (under) changed.baseHeightMeters = supportBottom(under, bottom(under), changed);
  // Follow the existing centred stack, never pull unrelated neighbours up.
  const pending: [RoboticsBody, RoboticsBody][] = [[body, changed]];
  const revised = new Map<string, RoboticsBody>([[body.id, changed]]);
  const balls = [...next.field.balls];
  for (const [before, after] of pending) {
    const rests = (item: RoboticsBody | RoboticsBall) =>
      item.xMeters === before.xMeters &&
      item.yMeters === before.yMeters &&
      bottom(item) > bottom(before) &&
      Math.abs(supportBottom(before, bottom(before), item) - bottom(item)) < 1e-7;
    for (const child of next.field.bodies) {
      if (revised.has(child.id) || !rests(child)) continue;
      const raised = { ...child, baseHeightMeters: supportBottom(after, bottom(after), child) };
      revised.set(child.id, raised);
      pending.push([child, raised]);
    }
    for (const [i, ball] of balls.entries())
      if (rests(ball))
        balls[i] = { ...ball, baseHeightMeters: supportBottom(after, bottom(after), ball) };
  }
  return onCommit({
    ...next,
    field: {
      ...next.field,
      balls,
      bodies: next.field.bodies.map((item) => revised.get(item.id) ?? item),
    },
  });
}

export function RobotObjectInspector({
  studioMode = false,
  world,
  selection,
  running,
  onCommit,
  onError,
  onRotate,
  onDuplicate,
  onRemove,
}: {
  studioMode?: boolean;
  world: RoboticsWorldDocument;
  selection: RoboticsObjectKey | null;
  running: boolean;
  onCommit: (world: RoboticsWorldDocument) => boolean;
  onError: (message: string) => void;
  onRotate: (angle: number) => void;
  onDuplicate: () => void;
  onRemove: () => void;
}) {
  const wall = world.field.obstacles.find((item) => selection === `wall:${item.id}`);
  const ball = world.field.balls.find((item) => selection === `ball:${item.id}`);
  const body = world.field.bodies?.find((item) => selection === `body:${item.id}`);
  const marks = world.field.floorMarks.filter(
    (item) =>
      selection === `mark:${item.id}` ||
      (item.groupId && selection === `mark-group:${item.groupId}`),
  );
  const mark = marks[0];
  const decoration = world.field.visuals?.find((item) => selection === `decoration:${item.id}`);
  const grouped = !!mark?.groupId;
  const selected = wall ?? ball ?? body ?? mark ?? decoration;
  const sample = (wall ?? body ?? ball)?.appearance;
  const fixedSampleSize = Boolean(sample && !editableDimensions(sample.variantId));
  function resizedWall(item: RoboticsRectObstacle, patch: Partial<RoboticsRectObstacle>) {
    const value = { ...item, ...patch },
      a = value.appearance;
    if (!a) return value;
    if (patch.massKg !== undefined)
      return { ...value, appearance: { ...a, massMode: 'manual' as const } };
    return a.massMode === 'auto' && editableDimensions(a.variantId)
      ? {
          ...value,
          massKg: fieldMaterialMass(
            a,
            value.widthMeters,
            value.heightMeters,
            value.verticalHeightMeters ?? 0.1,
          ),
        }
      : value;
  }
  function resizedBody(item: RoboticsBody, next: RoboticsBody) {
    const a = next.appearance;
    if (!a) return next;
    if (item.massKg !== next.massKg)
      return { ...next, appearance: { ...a, massMode: 'manual' as const } };
    return next.kind === 'box' && a.massMode === 'auto' && editableDimensions(a.variantId)
      ? {
          ...next,
          massKg: fieldMaterialMass(a, next.widthMeters, next.depthMeters, next.heightMeters),
        }
      : next;
  }
  const patchWall = (patch: Partial<RoboticsRectObstacle>) =>
    onCommit({
      ...world,
      field: {
        ...world.field,
        obstacles: world.field.obstacles.map((item) =>
          item === wall ? resizedWall(item, patch) : item,
        ),
      },
    });
  const patchBall = (patch: Partial<RoboticsBall>) =>
    onCommit({
      ...world,
      field: {
        ...world.field,
        balls: world.field.balls.map((item) =>
          item === ball
            ? {
                ...item,
                ...patch,
                ...(patch.massKg !== undefined && item.appearance
                  ? { appearance: { ...item.appearance, massMode: 'manual' as const } }
                  : {}),
              }
            : item,
        ),
      },
    });
  const patchBody = (next: RoboticsBody) =>
    onCommit({
      ...world,
      field: {
        ...world.field,
        bodies: world.field.bodies!.map((item) => (item === body ? resizedBody(item, next) : item)),
      },
    });
  const spatial = world.physicsProfile === 'rigid-body-3d-v1';
  const load = ball ?? body;
  const bottom = (item: RoboticsBody | RoboticsBall) =>
    item.baseHeightMeters ?? terrainBottom(world.field.obstacles, item);
  const top = (item: RoboticsBody) =>
    load ? supportBottom(item, bottom(item), load) : bottom(item) + 2 * bodyExtents(item).z;
  const physical = load ?? wall;
  function orient(axis: keyof FieldAngles, value: number) {
    if (!physical || physical.editLocked) return false;
    return orientFieldObject(
      world,
      physical,
      { ...fieldAngles(physical), [axis]: radians(value) },
      onCommit,
    );
  }
  function placeOn(support: RoboticsBody | undefined, baseHeightMeters: number, findFree = false) {
    if (!load || !isRoboticsWorldV3(world)) return false;
    const next = setRoboticsPhysicsMode(world, 'spatial');
    const proposal = (xMeters: number, yMeters: number) => {
      const position = { xMeters, yMeters, baseHeightMeters };
      return {
        ...next,
        field: {
          ...next.field,
          bodies: next.field.bodies.map((item) =>
            item.id === body?.id ? { ...item, ...position } : item,
          ),
          balls: next.field.balls.map((item) =>
            item.id === ball?.id ? { ...item, ...position } : item,
          ),
        },
      };
    };
    const target = proposal(support?.xMeters ?? load.xMeters, support?.yMeters ?? load.yMeters);
    if (!findFree || parseRoboticsWorldDocument(target).ok) return onCommit(target);
    // Taking an item off a stack must leave its support in place. Look for
    // clearance beside that stack and validate the entire scene before moving.
    const radius = (item: RoboticsBody | RoboticsBall) =>
      'kind' in item ? Math.hypot(bodyExtents(item).x, bodyExtents(item).y) : item.radiusMeters;
    const below = next.field.bodies.filter(
      (b) =>
        b.id !== load.id &&
        Math.hypot(b.xMeters - load.xMeters, b.yMeters - load.yMeters) < radius(b) + radius(load),
    );
    const distance = radius(load) + Math.max(0.01, ...below.map(radius)) + 0.005;
    for (const scale of [1, 1.5, 2])
      for (let i = 0; i < 8; i++) {
        const angle = (Math.PI * i) / 4;
        const candidate = proposal(
          load.xMeters + distance * scale * Math.cos(angle),
          load.yMeters + distance * scale * Math.sin(angle),
        );
        if (parseRoboticsWorldDocument(candidate).ok) return onCommit(candidate);
      }
    onError('Рядом нет свободного места. Сдвиньте предмет в сторону и выберите поле ещё раз.');
    return false;
  }
  const patchDecoration = (patch: Partial<RoboticsFieldDecoration>) =>
    onCommit({
      ...world,
      field: {
        ...world.field,
        visuals: (world.field.visuals ?? []).map((item) =>
          item === decoration ? { ...item, ...patch } : item,
        ),
      },
    });
  const patchMark = (next: RoboticsFloorMark) =>
    onCommit({
      ...world,
      field: {
        ...world.field,
        floorMarks: world.field.floorMarks.map((item) => (item === mark ? next : item)),
      },
    });
  const patchMarks = (patch: { label?: string; color?: string; widthMeters?: number }) =>
    onCommit({
      ...world,
      field: {
        ...world.field,
        floorMarks: world.field.floorMarks.map((item) =>
          marks.includes(item) ? { ...item, ...patch } : item,
        ),
      },
    });
  const numeric = (
    label: string,
    value: number,
    min: number,
    max: number,
    update: (value: number) => boolean,
    step = 0.01,
    unit = 'м',
    readOnly = false,
  ) => (
    <RoboticsNumberField
      key={`${selection}:${label}`}
      label={label}
      value={value}
      min={min}
      max={max}
      step={step}
      unit={unit}
      disabled={running || readOnly}
      onCommit={update}
      onValidationReset={() => onError('')}
    />
  );
  function coordinate(
    key: 'xMeters' | 'yMeters',
    label: string,
    value: number,
    min: number,
    max: number,
    update: (value: number) => boolean,
    span = 0,
  ) {
    if (!studioMode) return numeric(label, value, min, max, update);
    const axis = studioAxis(world.field, key, span);
    return numeric(
      label,
      axis.read(value),
      axis.min,
      axis.max,
      (v) => update(axis.write(v)),
      0.1,
      'см',
    );
  }
  function moveGroup(axis: 'xMeters' | 'yMeters', value: number) {
    if (!mark?.groupPivot || !selection) return false;
    try {
      return onCommit(
        translateRoboticsObject(
          world,
          selection,
          axis === 'xMeters' ? value - mark.groupPivot.xMeters : 0,
          axis === 'yMeters' ? value - mark.groupPivot.yMeters : 0,
        ),
      );
    } catch (error) {
      onError(error instanceof Error ? error.message : 'Штамп выходит за границы поля.');
      return false;
    }
  }
  const ballPreset = ball
    ? BALL_PRESETS.find(
        (item) =>
          Math.abs(item.radiusMeters - ball.radiusMeters) < 0.0005 &&
          Math.abs(item.massKg - ball.massKg) < 0.003,
      )
    : undefined;
  const canPreset =
    body?.kind === 'can'
      ? CAN_PRESETS.find(
          (item) =>
            Math.abs(item.radiusMeters - body.radiusMeters) < 0.001 &&
            Math.abs(item.heightMeters - body.heightMeters) < 0.005,
        )
      : undefined;
  const canFill =
    body?.kind === 'can' && canPreset
      ? CAN_FILL_PRESETS.find(
          (item) =>
            Math.abs(body.massKg - (canPreset.shellKg + canPreset.volumeLiters * item.fraction)) <
            0.005,
        )
      : undefined;
  const cubePreset =
    body?.kind === 'box'
      ? CUBE_PRESETS.find(
          (item) =>
            Math.abs(item.sideMeters - body.widthMeters) < 0.001 &&
            Math.abs(item.sideMeters - body.depthMeters) < 0.001 &&
            Math.abs(item.sideMeters - body.heightMeters) < 0.001,
        )
      : undefined;

  if (selection === 'robot')
    return (
      <section className="robotics-settings-group" data-testid="robotics-object-inspector">
        <h3>Старт робота</h3>
        <div className="robotics-form-grid">
          {coordinate(
            'xMeters',
            'Старт X',
            world.initialPose.xMeters,
            0,
            world.field.widthMeters,
            (value) =>
              onCommit({ ...world, initialPose: { ...world.initialPose, xMeters: value } }),
          )}
          {coordinate(
            'yMeters',
            'Старт Y',
            world.initialPose.yMeters,
            0,
            world.field.heightMeters,
            (value) =>
              onCommit({ ...world, initialPose: { ...world.initialPose, yMeters: value } }),
          )}
          {numeric(
            'Направление робота',
            studioMode
              ? studioCourse(world.initialPose.headingRadians)
              : degrees(world.initialPose.headingRadians),
            -180,
            180,
            (value) =>
              onCommit({
                ...world,
                initialPose: {
                  ...world.initialPose,
                  headingRadians: studioMode ? labHeading(value) : radians(value),
                },
              }),
            1,
            '°',
          )}
        </div>
        <p className="robotics-help">
          Сохраняется старт, а не положение после запуска. Конструкция и крепления — в разделе
          «Робот».
        </p>
      </section>
    );
  if (!selected)
    return (
      <p className="robotics-help robotics-selection-hint">
        Выберите предмет на поле или в списке. Перетаскивание — один шаг истории.
      </p>
    );

  return (
    <section
      className="robotics-settings-group robotics-object-inspector"
      key={selection}
      data-testid="robotics-object-inspector"
    >
      <h3>{selected.label ?? selected.id}</h3>
      {ball || body ? (
        <p className="robotics-object-dimensions">
          {ball
            ? `Мяч · Ø ${format.format(ball.radiusMeters * 2000)} мм · ${format.format(ball.massKg * 1000)} г`
            : body?.kind === 'can'
              ? `Банка · Ø ${format.format(body.radiusMeters * 2000)} × ${format.format(body.heightMeters * 1000)} мм · ${format.format(body.massKg * 1000)} г`
              : body?.kind === 'box'
                ? `Брусок · ${format.format(body.widthMeters * 1000)} × ${format.format(body.depthMeters * 1000)} × ${format.format(body.heightMeters * 1000)} мм · ${format.format(body.massKg * 1000)} г`
                : ''}
        </p>
      ) : null}
      {physical && isRoboticsWorldV3(world) && (
        <fieldset className="studio-object-level" disabled={running || physical.editLocked}>
          <legend>Размещение в 3D</legend>
          <div className="studio-tilt-angles">
            {numeric(
              'Наклон X',
              degrees(physical.tiltXRadians ?? 0),
              -180,
              180,
              (v) => orient('tiltXRadians', v),
              1,
              '°',
            )}
            {numeric(
              'Наклон Y',
              degrees(physical.tiltYRadians ?? 0),
              -180,
              180,
              (v) => orient('tiltYRadians', v),
              1,
              '°',
            )}
          </div>
          {load ? (
            <>
              <label className="robotics-select-field">
                Поставить на
                <select
                  aria-label="Поставить на"
                  value=""
                  onChange={(event) => {
                    const support = world.field.bodies.find(
                      (item) => item.id === event.currentTarget.value,
                    );
                    placeOn(
                      support,
                      support ? top(support) : terrainBottom(world.field.obstacles, load),
                      !support,
                    );
                  }}
                >
                  <option value="" disabled>
                    Выберите опору
                  </option>
                  <option value=":floor">Поле</option>
                  {world.field.bodies
                    .filter((item) => item.id !== load.id)
                    .map((item, i) => (
                      <option key={item.id} value={item.id} disabled={top(item) > 3}>
                        {i + 1}. {item.label ?? item.id} · {format.format(top(item) * 1000)} мм
                      </option>
                    ))}
                </select>
              </label>
              {numeric(
                'Низ над полем',
                bottom(load) * 1000,
                0,
                3000,
                (v) => placeOn(undefined, v / 1000),
                1,
                'мм',
              )}
            </>
          ) : (
            wall &&
            numeric(
              'Низ над полем',
              (wall.baseHeightMeters ?? 0) * 1000,
              0,
              1000,
              (v) => patchWall({ baseHeightMeters: v / 1000 }),
              1,
              'мм',
            )
          )}
          <p className="robotics-help">
            {wall
              ? 'Высота от поля до нижней точки. В опыте рельеф закреплён.'
              : spatial
                ? 'Высота до нижней точки с учётом наклона. Без опоры предмет упадёт при запуске.'
                : 'Размещение по высоте включит динамику 3D.'}
          </p>
        </fieldset>
      )}
      {body &&
        isRoboticsWorldV3(world) &&
        (spatial || world.physicsProfile === 'rigid-body-2d-v1') && (
          <div className="studio-body-load">
            {body.kind === 'box' && body.fixed ? (
              <span>Закреплён</span>
            ) : (
              <>
                <span>Подвижный</span>
                <span title="Сила тяжести">Вес {format.format(body.massKg * 9.81)} Н</span>
                <span title="Сопротивление при скольжении по покрытию поля">
                  Трение{' '}
                  {format.format(
                    body.massKg *
                      9.81 *
                      body.slidingFrictionCoefficient *
                      (world.physics && world.field.surface
                        ? fieldSurface(world.field.surface, world.field.surfaceTuning)
                            .gripMultiplier
                        : 1),
                  )}{' '}
                  Н
                </span>
              </>
            )}
          </div>
        )}
      {sample ? (
        <p className="robotics-object-dimensions">Материал · {materialNames[sample.material]}</p>
      ) : null}
      {sample && (ball || body) ? (
        <label className="robotics-select-field robotics-object-preset">
          Образец Studio
          <select
            aria-label="Образец Studio"
            value={sample.variantId}
            disabled={running || physical?.editLocked}
            onChange={(event) => {
              const item = FIELD_CATALOG.find((candidate) => candidate.id === event.target.value);
              if (!item?.studio) return;
              if (ball && item.kind === 'ball') {
                const replacement = buildCatalogBall(ball.id, ball, item);
                onCommit({
                  ...world,
                  field: {
                    ...world.field,
                    balls: world.field.balls.map((b) =>
                      b === ball ? { ...ball, ...replacement, ...fieldAngles(ball) } : b,
                    ),
                  },
                });
              }
              if (body && item.kind === body.kind) {
                const replacement = buildCatalogBody(body.kind, body.id, body, item);
                onCommit({
                  ...world,
                  field: {
                    ...world.field,
                    bodies: world.field.bodies!.map((b) =>
                      b === body ? { ...body, ...replacement, ...fieldAngles(body) } : b,
                    ),
                  },
                });
              }
            }}
          >
            {FIELD_CATALOG.filter(
              (item) => item.studio && item.kind === (ball ? 'ball' : body?.kind),
            ).map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {ball && !sample ? (
        <label className="robotics-select-field robotics-object-preset">
          Размер мяча
          <select
            aria-label="Тип мяча"
            disabled={running}
            value={ballPreset?.id ?? ''}
            onChange={(event) => {
              const next = applyBallPreset(ball, event.target.value as BallPresetId);
              patchBall({ radiusMeters: next.radiusMeters, massKg: next.massKg });
            }}
          >
            <option value="">Свой диаметр и масса</option>
            {BALL_PRESETS.map((item) => (
              <option value={item.id} key={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {body?.kind === 'can' && !sample ? (
        <div className="robotics-object-preset-row">
          <label className="robotics-select-field">
            Размер банки
            <select
              aria-label="Объём банки"
              disabled={running}
              value={canPreset?.id ?? ''}
              onChange={(event) => {
                const next = applyCanPreset(
                  body,
                  event.target.value as CanPresetId,
                  canFill?.id ?? 'empty',
                );
                patchBody(next);
              }}
            >
              <option value="">Свой размер</option>
              {CAN_PRESETS.map((item) => (
                <option value={item.id} key={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          <label className="robotics-select-field">
            Наполнение
            <select
              aria-label="Наполнение банки"
              disabled={running}
              value={canFill?.id ?? ''}
              onChange={(event) => {
                const next = applyCanPreset(
                  body,
                  canPreset?.id ?? '330',
                  event.target.value as CanFillId,
                );
                patchBody(next);
              }}
            >
              <option value="">Своя масса</option>
              {CAN_FILL_PRESETS.map((item) => (
                <option value={item.id} key={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : null}
      {body?.kind === 'box' && !sample ? (
        <label className="robotics-select-field robotics-object-preset">
          Размер кубика
          <select
            aria-label="Размер кубика"
            disabled={running}
            value={cubePreset?.id ?? ''}
            onChange={(event) =>
              patchBody(applyCubePreset(body, event.target.value as CubePresetId))
            }
          >
            <option value="">Свой размер</option>
            {CUBE_PRESETS.map((item) => (
              <option value={item.id} key={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <label className="robotics-select-field">
        Название
        <input
          key={`${selected.id}:${selected.label ?? selected.id}`}
          aria-label="Название предмета"
          type="text"
          maxLength={80}
          disabled={running}
          defaultValue={selected.label ?? selected.id}
          onBlur={(event) => {
            const label = event.target.value.trim();
            const accepted = wall
              ? patchWall({ label })
              : ball
                ? patchBall({ label })
                : body
                  ? patchBody({ ...body, label })
                  : decoration
                    ? patchDecoration({ label })
                    : patchMarks({ label });
            if (!accepted) event.target.value = selected.label ?? selected.id;
          }}
        />
      </label>
      {grouped ? (
        <p className="robotics-help">
          Цельный штамп трассы: {marks.length} {marks.length === 1 ? 'линия' : 'линии'}. Поворот,
          перенос и удаление действуют на весь штамп.
        </p>
      ) : null}
      <div className="robotics-form-grid">
        {decoration ? (
          <>
            {coordinate(
              'xMeters',
              'X на поле',
              decoration.xMeters,
              0,
              world.field.widthMeters,
              (value) => patchDecoration({ xMeters: value }),
              decoration.widthMeters,
            )}
            {coordinate(
              'yMeters',
              'Y на поле',
              decoration.yMeters,
              0,
              world.field.heightMeters,
              (value) => patchDecoration({ yMeters: value }),
              decoration.heightMeters,
            )}
            {numeric(
              decoration.kind === 'circle' ? 'Диаметр круга' : 'Ширина элемента',
              decoration.widthMeters,
              0.02,
              world.field.widthMeters,
              (value) =>
                patchDecoration(
                  decoration.kind === 'circle'
                    ? { widthMeters: value, heightMeters: value }
                    : { widthMeters: value },
                ),
            )}
            {decoration.kind !== 'circle'
              ? numeric(
                  decoration.kind === 'text' ? 'Высота текста' : 'Высота элемента',
                  decoration.heightMeters,
                  0.02,
                  world.field.heightMeters,
                  (value) => patchDecoration({ heightMeters: value }),
                )
              : null}
            <label className="robotics-number-field">
              <span>Цвет контура</span>
              <input
                aria-label="Цвет контура"
                type="color"
                value={decoration.strokeColor}
                disabled={running}
                onChange={(event) => patchDecoration({ strokeColor: event.target.value })}
              />
            </label>
            {decoration.kind === 'rectangle' || decoration.kind === 'circle' ? (
              <>
                <label className="robotics-grid-toggle">
                  <input
                    type="checkbox"
                    aria-label="Заливка фигуры"
                    disabled={running}
                    checked={decoration.fillEnabled}
                    onChange={(event) => patchDecoration({ fillEnabled: event.target.checked })}
                  />
                  Заливка
                </label>
                <label className="robotics-number-field">
                  <span>Цвет заливки</span>
                  <input
                    type="color"
                    aria-label="Цвет заливки"
                    value={decoration.fillColor}
                    disabled={running || !decoration.fillEnabled}
                    onChange={(event) => patchDecoration({ fillColor: event.target.value })}
                  />
                </label>
              </>
            ) : null}
            {decoration.kind === 'text' ? (
              <label className="robotics-select-field robotics-visual-text">
                Текст
                <input
                  type="text"
                  maxLength={120}
                  aria-label="Надпись на поле"
                  key={decoration.id + decoration.text}
                  defaultValue={decoration.text ?? ''}
                  disabled={running}
                  onBlur={(event) => {
                    const value = event.target.value.trim();
                    if (value) patchDecoration({ text: value });
                  }}
                />
              </label>
            ) : null}
          </>
        ) : null}
        {wall ? (
          <>
            {coordinate(
              'xMeters',
              wall.appearance ? 'X предмета' : 'X стены',
              wall.xMeters + (wall.appearance ? wall.widthMeters / 2 : 0),
              wall.appearance ? 0 : -Math.hypot(world.field.widthMeters, world.field.heightMeters),
              world.field.widthMeters,
              (value) =>
                patchWall({ xMeters: value - (wall.appearance ? wall.widthMeters / 2 : 0) }),
            )}
            {coordinate(
              'yMeters',
              wall.appearance ? 'Y предмета' : 'Y стены',
              wall.yMeters + (wall.appearance ? wall.heightMeters / 2 : 0),
              wall.appearance ? 0 : -Math.hypot(world.field.widthMeters, world.field.heightMeters),
              world.field.heightMeters,
              (value) =>
                patchWall({ yMeters: value - (wall.appearance ? wall.heightMeters / 2 : 0) }),
            )}
            {numeric(
              wall.appearance ? 'Ширина предмета' : 'Длина стены',
              wall.widthMeters,
              0.02,
              Math.hypot(world.field.widthMeters, world.field.heightMeters),
              (value) => patchWall({ widthMeters: value }),
            )}
            {numeric(
              wall.appearance ? 'Длина предмета' : 'Толщина стены',
              wall.heightMeters,
              0.01,
              Math.hypot(world.field.widthMeters, world.field.heightMeters),
              (value) => patchWall({ heightMeters: value }),
            )}
            {wall.verticalHeightMeters !== undefined &&
              numeric(
                wall.appearance ? 'Высота предмета' : 'Высота стены',
                wall.verticalHeightMeters,
                0.01,
                1,
                (value) => patchWall({ verticalHeightMeters: value }),
                0.001,
              )}
            {wall.massKg !== undefined &&
              numeric(
                wall.appearance ? 'Масса предмета' : 'Масса доски',
                wall.massKg * 1000,
                0.1,
                5000,
                (value) => patchWall({ massKg: value / 1000 }),
                0.001,
                'г',
              )}
            {numeric(
              wall.appearance ? 'Угол предмета' : 'Угол стены',
              degrees(wall.headingRadians ?? 0),
              -180,
              180,
              (value) =>
                isRoboticsWorldV3(world)
                  ? orient('headingRadians', value)
                  : patchWall({ headingRadians: radians(value) }),
              1,
              '°',
              wall.editLocked,
            )}
          </>
        ) : null}
        {ball ? (
          <>
            {coordinate('xMeters', 'X мяча', ball.xMeters, 0, world.field.widthMeters, (value) =>
              patchBall({ xMeters: value }),
            )}
            {coordinate('yMeters', 'Y мяча', ball.yMeters, 0, world.field.heightMeters, (value) =>
              patchBall({ yMeters: value }),
            )}
            {numeric(
              'Угол мяча',
              degrees(ball.headingRadians ?? 0),
              -180,
              180,
              (value) =>
                isRoboticsWorldV3(world)
                  ? orient('headingRadians', value)
                  : patchBall({ headingRadians: radians(value) }),
              1,
              '°',
              ball.editLocked,
            )}
            {numeric(
              'Диаметр мяча',
              ball.radiusMeters * 2,
              ROBOTICS_BALL_LIMITS.radiusMeters.min * 2,
              ROBOTICS_BALL_LIMITS.radiusMeters.max * 2,
              (value) => patchBall({ radiusMeters: value / 2 }),
              0.0001,
              'м',
              fixedSampleSize,
            )}
          </>
        ) : null}
        {body ? (
          <>
            {coordinate(
              'xMeters',
              body.kind === 'can' ? 'X банки' : 'X бруска',
              body.xMeters,
              0,
              world.field.widthMeters,
              (value) => patchBody({ ...body, xMeters: value }),
            )}
            {coordinate(
              'yMeters',
              body.kind === 'can' ? 'Y банки' : 'Y бруска',
              body.yMeters,
              0,
              world.field.heightMeters,
              (value) => patchBody({ ...body, yMeters: value }),
            )}
            {body.kind === 'can' ? (
              numeric(
                'Диаметр банки',
                body.radiusMeters * 2,
                ROBOTICS_BODY_LIMITS.radiusMeters.min * 2,
                ROBOTICS_BODY_LIMITS.radiusMeters.max * 2,
                (value) => patchBody({ ...body, radiusMeters: value / 2 }),
                0.0001,
                'м',
                fixedSampleSize,
              )
            ) : (
              <>
                {numeric(
                  'Длина бруска',
                  body.widthMeters,
                  ROBOTICS_BODY_LIMITS.widthMeters.min,
                  ROBOTICS_BODY_LIMITS.widthMeters.max,
                  (value) => patchBody({ ...body, widthMeters: value }),
                  0.0001,
                  'м',
                  fixedSampleSize,
                )}
                {numeric(
                  'Ширина бруска',
                  body.depthMeters,
                  ROBOTICS_BODY_LIMITS.depthMeters.min,
                  ROBOTICS_BODY_LIMITS.depthMeters.max,
                  (value) => patchBody({ ...body, depthMeters: value }),
                  0.0001,
                  'м',
                  fixedSampleSize,
                )}
              </>
            )}
            {numeric(
              body.kind === 'can' ? 'Высота банки' : 'Высота бруска',
              body.heightMeters,
              ROBOTICS_BODY_LIMITS.heightMeters.min,
              ROBOTICS_BODY_LIMITS.heightMeters.max,
              (value) => patchBody({ ...body, heightMeters: value }),
              0.0001,
              'м',
              fixedSampleSize,
            )}
            {numeric(
              'Угол предмета',
              degrees(body.headingRadians),
              -180,
              180,
              (value) => orient('headingRadians', value),
              1,
              '°',
              body.editLocked,
            )}
          </>
        ) : null}
        {grouped && mark?.groupPivot ? (
          <>
            {coordinate(
              'xMeters',
              'Центр штампа X',
              mark.groupPivot.xMeters,
              0,
              world.field.widthMeters,
              (value) => moveGroup('xMeters', value),
            )}
            {coordinate(
              'yMeters',
              'Центр штампа Y',
              mark.groupPivot.yMeters,
              0,
              world.field.heightMeters,
              (value) => moveGroup('yMeters', value),
            )}
          </>
        ) : null}
        {mark && mark.kind !== 'area' && !grouped ? (
          <>
            {coordinate(
              'xMeters',
              'Начало линии X',
              mark.start.xMeters,
              0,
              world.field.widthMeters,
              (value) => patchMark({ ...mark, start: { ...mark.start, xMeters: value } }),
            )}
            {coordinate(
              'yMeters',
              'Начало линии Y',
              mark.start.yMeters,
              0,
              world.field.heightMeters,
              (value) => patchMark({ ...mark, start: { ...mark.start, yMeters: value } }),
            )}
            {coordinate(
              'xMeters',
              'Конец линии X',
              mark.end.xMeters,
              0,
              world.field.widthMeters,
              (value) => patchMark({ ...mark, end: { ...mark.end, xMeters: value } }),
            )}
            {coordinate(
              'yMeters',
              'Конец линии Y',
              mark.end.yMeters,
              0,
              world.field.heightMeters,
              (value) => patchMark({ ...mark, end: { ...mark.end, yMeters: value } }),
            )}
            {mark.kind === 'curve' ? (
              <>
                {coordinate(
                  'xMeters',
                  'Изгиб X',
                  mark.control.xMeters,
                  0,
                  world.field.widthMeters,
                  (value) => patchMark({ ...mark, control: { ...mark.control, xMeters: value } }),
                )}
                {coordinate(
                  'yMeters',
                  'Изгиб Y',
                  mark.control.yMeters,
                  0,
                  world.field.heightMeters,
                  (value) => patchMark({ ...mark, control: { ...mark.control, yMeters: value } }),
                )}
              </>
            ) : null}
          </>
        ) : null}
        {mark && mark.kind !== 'area'
          ? numeric(
              'Толщина линии',
              mark.widthMeters,
              0.005,
              0.2,
              (value) => patchMarks({ widthMeters: value }),
              0.005,
            )
          : null}
        {mark?.kind === 'area' ? (
          <>
            {coordinate(
              'xMeters',
              'X зоны',
              mark.xMeters,
              0,
              world.field.widthMeters,
              (value) => patchMark({ ...mark, xMeters: value }),
              mark.widthMeters,
            )}
            {coordinate(
              'yMeters',
              'Y зоны',
              mark.yMeters,
              0,
              world.field.heightMeters,
              (value) => patchMark({ ...mark, yMeters: value }),
              mark.heightMeters,
            )}
            {numeric('Ширина зоны', mark.widthMeters, 0.02, world.field.widthMeters, (value) =>
              patchMark({ ...mark, widthMeters: value }),
            )}
            {numeric('Высота зоны', mark.heightMeters, 0.02, world.field.heightMeters, (value) =>
              patchMark({ ...mark, heightMeters: value }),
            )}
          </>
        ) : null}
        {mark ? (
          <label className="robotics-number-field">
            <span>Цвет разметки</span>
            <input
              aria-label="Цвет разметки"
              type="color"
              value={mark.color}
              disabled={running}
              onChange={(event) => patchMarks({ color: event.target.value })}
            />
          </label>
        ) : null}
      </div>
      {ball ? (
        <details className="robotics-settings-group robotics-object-physics">
          <summary>Физика мяча</summary>
          <div className="robotics-form-grid">
            {numeric(
              'Масса мяча',
              ball.massKg * (sample ? 1000 : 1),
              ROBOTICS_BALL_LIMITS.massKg.min * (sample ? 1000 : 1),
              ROBOTICS_BALL_LIMITS.massKg.max * (sample ? 1000 : 1),
              (value) => patchBall({ massKg: value / (sample ? 1000 : 1) }),
              sample ? 0.001 : 0.01,
              sample ? 'г' : 'кг',
            )}
            {isRoboticsWorldV3(world) ? (
              <>
                {numeric(
                  'Сопротивление качению',
                  ball.rollingResistanceCoefficient!,
                  0,
                  1,
                  (value) => patchBall({ rollingResistanceCoefficient: value }),
                  0.001,
                  '',
                )}
                {world.physicsProfile === 'rigid-body-3d-v1' && (
                  <>
                    {numeric(
                      'Скольжение по полю',
                      ball.slidingFrictionCoefficient ?? ball.contactFrictionCoefficient!,
                      0,
                      1,
                      (value) => patchBall({ slidingFrictionCoefficient: value }),
                      0.01,
                      '',
                    )}
                    {numeric(
                      'Торможение вращения',
                      ball.spinResistanceCoefficient ?? 0.01,
                      0,
                      1,
                      (value) => patchBall({ spinResistanceCoefficient: value }),
                      0.001,
                      '',
                    )}
                    <label className="robotics-select-field">
                      Распределение массы
                      <select
                        aria-label="Распределение массы"
                        disabled={running}
                        value={objectInertiaFactor(ball)}
                        onChange={(e) =>
                          patchBall({ inertiaFactor: Number(e.currentTarget.value) })
                        }
                      >
                        <option value={0.4}>Сплошной шар</option>
                        <option value={2 / 3}>Полый мяч</option>
                        {ball.inertiaFactor &&
                          ball.inertiaFactor !== 0.4 &&
                          ball.inertiaFactor !== 2 / 3 && (
                            <option value={ball.inertiaFactor}>Свой коэффициент</option>
                          )}
                      </select>
                    </label>
                  </>
                )}
                {numeric(
                  'Контактное трение мяча',
                  ball.contactFrictionCoefficient!,
                  0,
                  1,
                  (value) => patchBall({ contactFrictionCoefficient: value }),
                  0.01,
                  '',
                )}
              </>
            ) : (
              numeric(
                'Трение скольжения по полу',
                ball.frictionCoefficient,
                0,
                1,
                (value) => patchBall({ frictionCoefficient: value }),
                0.01,
                '',
              )
            )}
            {numeric(
              'Упругость мяча',
              ball.restitution,
              0,
              1,
              (value) => patchBall({ restitution: value }),
              0.05,
              '',
            )}
          </div>
          <p className="robotics-help">
            {isRoboticsWorldV3(world)
              ? 'Мяч катится по полу. Упругость задаёт отскок, контактное трение — взаимодействие при касании.'
              : 'Прежняя модель: мяч скользит по плоскости, обратная нагрузка на робот не рассчитывается.'}
          </p>
        </details>
      ) : null}
      {body ? (
        <details className="robotics-settings-group robotics-object-physics" open>
          <summary>{body.kind === 'can' ? 'Физика банки' : 'Физика бруска'}</summary>
          <div className="robotics-form-grid">
            {body.kind === 'can' &&
              world.physicsProfile === 'rigid-body-3d-v1' &&
              numeric(
                'Инерция банки',
                objectInertiaFactor(body),
                0.5,
                1,
                (value) => patchBody({ ...body, inertiaFactor: value }),
                0.05,
                '',
              )}
            {body.kind === 'can' &&
              world.physicsProfile === 'rigid-body-3d-v1' &&
              numeric(
                'Сопротивление качению',
                body.rollingResistanceCoefficient ?? 0.002,
                0,
                1,
                (value) => patchBody({ ...body, rollingResistanceCoefficient: value }),
                0.001,
                '',
              )}
            {numeric(
              body.kind === 'can' ? 'Масса банки' : 'Масса бруска',
              body.massKg * (sample ? 1000 : 1),
              ROBOTICS_BODY_LIMITS.massKg.min * (sample ? 1000 : 1),
              ROBOTICS_BODY_LIMITS.massKg.max * (sample ? 1000 : 1),
              (value) => patchBody({ ...body, massKg: value / (sample ? 1000 : 1) }),
              sample ? 0.001 : 0.01,
              sample ? 'г' : 'кг',
            )}
            {numeric(
              'Трение скольжения предмета',
              body.slidingFrictionCoefficient,
              0,
              1,
              (value) => patchBody({ ...body, slidingFrictionCoefficient: value }),
              0.01,
              '',
            )}
            {numeric(
              'Контактное трение предмета',
              body.contactFrictionCoefficient,
              0,
              1,
              (value) => patchBody({ ...body, contactFrictionCoefficient: value }),
              0.01,
              '',
            )}
            {numeric(
              'Упругость предмета',
              body.restitution,
              0,
              1,
              (value) => patchBody({ ...body, restitution: value }),
              0.05,
              '',
            )}
          </div>
          <p className="robotics-help">
            {spatial
              ? 'Чем выше центр массы и уже основание, тем легче опрокинуть предмет.'
              : 'Для падения и опрокидывания выберите «Динамика 3D» в настройках поля.'}
          </p>
        </details>
      ) : null}
      {mark ? (
        <p className="robotics-help">
          Разметка не мешает движению. Датчик S3 робота EV3 считывает её цвет.
        </p>
      ) : null}
      <div className="robotics-object-actions">
        {mark?.kind !== 'area' ? (
          <button
            type="button"
            className="robotics-button"
            disabled={running || physical?.editLocked}
            onClick={() => onRotate(Math.PI / 2)}
          >
            Повернуть на 90°
          </button>
        ) : null}
        <button type="button" className="robotics-button" disabled={running} onClick={onDuplicate}>
          Дублировать предмет
        </button>
        <button
          type="button"
          className="robotics-button danger"
          disabled={running}
          onClick={onRemove}
        >
          Удалить предмет
        </button>
      </div>
    </section>
  );
}
