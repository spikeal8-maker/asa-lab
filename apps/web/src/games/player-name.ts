// The legacy random alias is never a chosen nickname (spaces aren't permitted).
// Use a stable, readable public pseudonym without publishing the account name.
const colors = [
  'Синий',
  'Серебряный',
  'Золотой',
  'Белый',
  'Зелёный',
  'Лунный',
  'Солнечный',
  'Звёздный',
  'Янтарный',
  'Рыжий',
  'Морской',
  'Снежный',
];
const animals = [
  'Сокол',
  'Кит',
  'Ягуар',
  'Лис',
  'Дельфин',
  'Барс',
  'Филин',
  'Тигр',
  'Орёл',
  'Пингвин',
  'Енот',
  'Ёж',
  'Дракон',
  'Лев',
  'Гепард',
  'Ворон',
];
export function playerName(alias: string, own?: string) {
  const legacy = /^Игрок ([0-9a-f]{6})$/i.exec(alias);
  if (!legacy) return alias;
  const n = parseInt(legacy[1]!, 16);
  return (
    own?.trim() ||
    colors[n % colors.length] + ' ' + animals[Math.floor(n / colors.length) % animals.length]
  );
}
