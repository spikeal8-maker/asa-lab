import { createStudioBlockWorkspace, type StudioBlockWorkspace } from '@asa-lab/robotics/document';

const literal = (value: number) => ({
  shadow: { type: 'asa_number', fields: { VALUE: value } },
});

/** Editable demonstration. Each sample is taken by the running simulation on the current field. */
export function sensorBlocks(useMark: boolean, port = 1): StudioBlockWorkspace {
  const graph = createStudioBlockWorkspace();
  const [start, loop] = graph.blocks.blocks;
  const speed = { NAME: 'SPEED' };
  start!.inputs = {
    DO: {
      block: {
        type: 'lesson_var_set',
        fields: speed,
        inputs: {
          VALUE: {
            ...literal(15),
            block: {
              type: 'studio_math',
              fields: { OP: 'ADD' },
              inputs: { A: literal(10), B: literal(useMark ? 5 : 15) },
            },
          },
        },
      },
    },
  };
  loop!.inputs = {
    DO: {
      block: {
        type: 'lesson_if_else',
        inputs: {
          CONDITION: {
            block: useMark
              ? { type: 'lesson_mark' }
              : {
                  type: 'lesson_compare_le',
                  inputs: {
                    A: { block: { type: 'lesson_range', fields: { PORT: String(port) } } },
                    B: literal(60),
                  },
                },
          },
          DO: { block: { type: 'robot_motor_stop', fields: { MOTOR: 'ALL' } } },
          ELSE: {
            block: {
              type: 'robot_motors',
              fields: { DIRECTION: 'FORWARD' },
              inputs: {
                SPEED: { ...literal(15), block: { type: 'lesson_var_get', fields: speed } },
              },
            },
          },
        },
        next: {
          block: {
            type: 'asa_wait',
            fields: { UNIT: 'SECONDS' },
            inputs: { TIME: literal(useMark ? 0.01 : 0.06) },
          },
        },
      },
    },
  };
  return graph;
}
