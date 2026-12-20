// Studio v29's teaching API is an adapter to the mechanical rover. Its
// pin aliases describe that model only, never the project's circuit.
export function studioPins(obs: {
  rover?: boolean;
  ping?: boolean;
  reflection: (i: number) => number;
  distance: () => number;
}) {
  const modes = new Map<number, string>();
  const duty = new Map<number, number>();
  function pin(n: number) {
    if (!obs.rover) throw Error('Команда выводов Studio требует колёсный робот TT или N20.');
    if (!Number.isInteger(n) || n < 0 || n > 19) throw Error('Выберите вывод D0–D13 или A0–A5.');
    return n;
  }
  const value = (n: number) => duty.get(n) ?? (modes.get(n) === 'INPUT_PULLUP' ? 255 : 0);
  const high = (n: number) => Number(value(n) >= 128);
  function speed(en: number, a: number, b: number) {
    return ((high(a) - high(b)) * 100 * value(en)) / 255;
  }
  function drive(n: number) {
    if ([4, 5, 7].includes(n)) return { left: speed(5, 4, 7) };
    if ([6, 8, 12].includes(n)) return { right: speed(6, 8, 12) };
    return {};
  }
  return {
    mode(n: number, kind: string) {
      modes.set(pin(n), kind);
      if (kind !== 'OUTPUT') duty.delete(n);
      return drive(n);
    },
    write(n: number, target: number, analog: boolean) {
      pin(n);
      if (analog && ![3, 5, 6, 9, 10, 11].includes(n))
        throw Error('Для ШИМ выберите D3, D5, D6, D9, D10 или D11.');
      if (!analog && modes.get(n) !== 'OUTPUT')
        throw Error('Сначала задайте pinMode(' + n + ', OUTPUT).');
      modes.set(n, 'OUTPUT');
      duty.set(n, analog ? Math.max(0, Math.min(255, Math.trunc(target))) : target ? 255 : 0);
      return drive(n);
    },
    read(n: number, analog: boolean) {
      const key = pin(analog && n < 6 ? n + 14 : n);
      if (analog && key < 14) throw Error('Для analogRead выберите A0–A5.');
      if (key >= 14 && key < 19 && modes.get(key) !== 'OUTPUT') {
        const brightness = obs.reflection(key - 14);
        return analog ? Math.round(1023 - brightness) : Number(brightness < 512);
      }
      return analog ? Math.round((value(key) * 1023) / 255) : high(key);
    },
    pulse(n: number, level: number, time: number) {
      const echo = obs.ping ? 9 : 10;
      if (pin(n) !== echo) throw Error('В Studio эхо дальномера подключено к D' + echo + '.');
      const cm = obs.distance();
      const us = Math.round(cm * 58);
      return level && cm < 999 && us <= time ? us : 0;
    },
  };
}
export function counter(from: number, to: number, step: number, mode: string) {
  const range = mode === 'RANGE';
  if (![from, to, step].every(Number.isSafeInteger) || step === 0 || (!range && step < 0))
    throw Error('Задайте целые границы и ненулевой шаг в направлении счёта.');
  const stride = mode === 'DOWN' ? -step : step;
  const span = (to - from) / stride;
  const count = Math.max(0, range ? Math.ceil(span) : Math.floor(span) + 1);
  if (count > 10000) throw Error('Задайте не больше 10 000 шагов счётчика.');
  return { count, stride };
}
