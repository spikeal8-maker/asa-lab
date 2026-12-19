import { useState } from 'react';
import { creatorViewToHref } from '../creator-portal/navigation';
import './WorkshopHome.css';
const projectsHref = creatorViewToHref({ kind: 'public-projects' });
export type PublicIntent = 'sign-in' | 'sign-up' | 'class-code';
const tools = [
  [
    'cube',
    '3D-моделирование',
    'Собери корпус из простых форм и подгони размеры деталей.',
    '3d-modeling',
  ],
  [
    'chip',
    'Электроника',
    'Подключи датчики к Arduino и проверь схему в симуляторе.',
    'electronics',
  ],
  [
    'key',
    'Программирование',
    'Составь алгоритм из блоков или напиши программу на C++.',
    'block-programming',
  ],
  ['pen', 'Рисование', 'Набросай эскиз и подбери цвета для своего проекта.', 'drawing'],
] as const;
const notes = [
  ['3D-модель', 'Спроектируй корпус с отверстиями под оси колёс.'],
  ['Код', 'Задай алгоритм объезда препятствий.'],
  ['Электроника', 'Соедини контроллер с драйвером моторов.'],
] as const;
const arrow = (
  <svg
    width="20"
    height="20"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    aria-hidden="true"
  >
    <path d="M3 12h17m-7-7 7 7-7 7" />
  </svg>
);
export function PublicEntryPage({
  onChoose,
}: {
  onChoose: (intent: PublicIntent) => void;
}): JSX.Element {
  const [pin, setPin] = useState(-1);
  const [menu, setMenu] = useState(false);
  return (
    <div className="workshop">
      <a href="#public-home-main" className="jump">
        Перейти к содержанию
      </a>
      <header>
        <div className="wrap bar">
          <a className="word" href="/">
            <img src="/asa-lab-mark.svg" width="43" height="43" alt="" />
            ASA Lab
          </a>
          <nav
            className={menu ? 'expanded' : ''}
            aria-label="Основная навигация"
            onClick={() => setMenu(false)}
          >
            <a href="#capabilities">Инструменты</a>
            <a href={projectsHref}>Проекты</a>
            <a href="#community">Сообщество</a>
            <a href="/for-teachers/">Учителям</a>
            <a href="#about">О проекте</a>
          </nav>
          <button className="login" onClick={() => onChoose('sign-in')}>
            Войти {arrow}
          </button>
          <button
            className="toggle"
            aria-expanded={menu}
            aria-label="Меню"
            onClick={() => setMenu(!menu)}
          >
            {menu ? '×' : '☰'}
          </button>
        </div>
      </header>
      <main id="public-home-main">
        <section className="intro">
          <div className="wrap stage">
            <div className="pitch">
              <div className="kicker">
                <i />
                Цифровая мастерская
              </div>
              <h1>
                Идея есть?
                <br />
                <span>
                  Сделай её.
                  <svg viewBox="0 0 380 20" aria-hidden="true">
                    <path d="M4 16Q127 -5 374 9Q379 10 374 14Q150 6 4 20Z" fill="#ff883e" />
                  </svg>
                </span>
              </h1>
              <p>
                Создавай 3D-модели, собирай схемы и пиши код прямо в браузере. Делись проектами с
                другими авторами в ASA Lab.
              </p>
              <div className="actions">
                <button className="primary" onClick={() => onChoose('sign-up')}>
                  Создать аккаунт {arrow}
                </button>
                <a className="secondary" href={projectsHref}>
                  Смотреть проекты
                </a>
              </div>
              <button className="join" onClick={() => onChoose('class-code')}>
                <svg
                  width="21"
                  height="21"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  aria-hidden="true"
                >
                  <path d="M2 9 12 4 22 9 12 14Z M6 11v6q6 5 12 0v-6 M22 9v7" />
                </svg>
                У меня есть код класса
              </button>
            </div>
            <div className="model">
              <img
                src="/landing/rover.webp"
                width="1152"
                height="960"
                alt="Учебный робот ASA на колёсах"
              />
              {notes.map(([name, note], i) => (
                <button
                  key={name}
                  aria-expanded={pin === i}
                  className={'pin pin' + i}
                  onClick={() => setPin(pin === i ? -1 : i)}
                >
                  <b>{pin === i ? '−' : '+'}</b>
                  {name}
                  {pin === i && <span>{note}</span>}
                </button>
              ))}
            </div>
          </div>
        </section>
        <section className="wrap kit" id="capabilities">
          <h2>Инструменты мастерской</h2>
          <div className="tiles">
            {tools.map(([image, title, copy, path]) => (
              <a key={path} href={'/features/' + path + '/'}>
                <img width="110" height="110" src={'/landing/' + image + '.webp'} alt="" />
                {arrow}
                <h3>{title}</h3>
                <p>{copy}</p>
              </a>
            ))}
          </div>
        </section>
        <section className="wrap pair" id="community">
          <article>
            <h2>Проекты сообщества</h2>
            <p>
              Загляни в галерею, чтобы найти идею для следующей работы. Публикуй свои проекты и
              отмечай те, что тебя вдохновили.
            </p>
            <a href={projectsHref}>Открыть галерею {arrow}</a>
          </article>
          <article>
            <h2>Мастерская для класса</h2>
            <p>
              Создайте класс, выдайте задание и собирайте работы учеников в одном месте. Ученики
              присоединяются по коду.
            </p>
            <a href="/for-teachers/">Преподавателям {arrow}</a>{' '}
            <a href="/for-schools/">Организациям {arrow}</a>
          </article>
        </section>
        <section className="wrap info" id="about">
          <h2>Об ASA Lab</h2>
          <details>
            <summary>Что ещё есть в мастерской?</summary>
            <p>
              Кроме инженерных проектов здесь можно играть в{' '}
              <a href="/features/chess-and-checkers/">шахматы и русские шашки</a>, разбирать позиции
              и сохранять результаты.
            </p>
          </details>
          <details id="development">
            <summary>Как развивается проект?</summary>
            <p>
              Мы развиваем инструменты точного проектирования, робототехнику и ИИ-помощника. Следить
              за изменениями можно на <a href="https://github.com/spikeal8-maker/asa-lab">GitHub</a>
              .
            </p>
          </details>
          <details>
            <summary>Как присоединиться к классу?</summary>
            <p>
              Попроси у преподавателя код и{' '}
              <button onClick={() => onChoose('class-code')}>введи его здесь</button>.
            </p>
          </details>
        </section>
      </main>
      <footer>
        <div className="wrap">
          <strong>ASA Lab</strong>
          <a href="/about/">О проекте</a>
          <a href="/safety/">Безопасность</a>
          <a href="/faq/">Вопросы и ответы</a>
          <a href="https://vk.ru/asalabru">ВКонтакте</a>
          <a href="https://github.com/spikeal8-maker/asa-lab">GitHub</a>
          <a href="/llms.txt">Для ИИ</a>
        </div>
      </footer>
    </div>
  );
}
