// Separate the supply, top digital header and bottom analogue header into
// lanes. Use the actual terminals so the leads meet rotated components exactly.
type Point = { x: number; y: number };
export function roverBends(a: string, p: string, b: string, start: Point, end: Point): Point[] {
  const horizontal = (y: number) => [
    { x: start.x, y },
    { x: end.x, y },
  ];
  const across = (y: number, x: number) => [
    { x: start.x, y },
    { x, y },
    { x, y: end.y },
  ];
  const rail = (x: number, y: number) => [
    { x, y: start.y },
    { x, y },
    { x: end.x, y },
  ];
  const around = (y: number, x: number, returnY: number) => [
    { x: start.x, y },
    { x, y },
    { x, y: returnY },
    { x: end.x, y: returnY },
  ];
  if (a === 'pack') return p === 'BAT+' ? around(332, 291, 633) : around(318, 277, 645);
  if (a === 'uno') {
    switch (p) {
      case 'vin':
        return across(633, 855);
      case 'power-gnd-1':
        return across(645, 868);
      case 'd13':
        return horizontal(208);
      case 'd2':
        return horizontal(208);
      case 'd12':
        return across(224, 837);
      case 'd10':
        return horizontal(274);
      case 'd9':
        return horizontal(290);
      case 'd8':
        return across(238, 823);
      case 'd7':
        return across(252, 809);
      case 'd6':
        return across(266, 795);
      case 'd5':
        return across(280, 781);
      case 'd4':
        return across(294, 767);
      case 'd3':
        return around(308, 743, 746);
      case 'a0':
        return horizontal(658);
      case 'a1':
        return horizontal(670);
    }
  }
  if (a === 'driver') {
    switch (p) {
      case 'OUT1':
        return horizontal(338);
      case 'OUT2':
        return horizontal(353);
      case 'OUT3':
        return horizontal(615);
      case 'OUT4':
        return horizontal(631);
      case '+5V':
        return b === 'front' ? rail(894, 183) : rail(882, 762);
      case 'GND':
        return b === 'front' ? rail(907, 195) : rail(920, 776);
    }
  }
  if (a === 'front') return p === 'vcc' ? around(183, 399, 234) : around(195, 412, 246);
  if (a === 'claw') return horizontal(p === 'vcc' ? 234 : 246);
  if (a === 'rear') return horizontal(p === 'vcc' ? 684 : 697);
  if (a === 'lineR') return horizontal(p === 'terminal-2' ? 684 : 697);
  throw new Error('Нет маршрута провода от ' + a + ' ' + p);
}
