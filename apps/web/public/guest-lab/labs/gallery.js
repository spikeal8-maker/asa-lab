window.asaModules["gallery"]=function(){
document.getElementById("galleryHook").innerHTML="<section id=\"tour\" aria-labelledby=\"gs-title\">\n <div class=\"wrap\">\n  <h2 class=\"sectionTitle\" id=\"gs-title\">Внутри ASA Lab</h2>\n  <div class=\"gs-modes\" role=\"group\" aria-label=\"Интерфейсы мастерских\">\n   <button type=\"button\" aria-pressed=\"true\"><svg class=\"ico\" aria-hidden=\"true\"><use href=\"#i-ai\"/></svg>ИИ</button>\n   <button type=\"button\" aria-pressed=\"false\"><svg class=\"ico\" aria-hidden=\"true\"><use href=\"#i-robot\"/></svg>Роботы</button>\n   <button type=\"button\" aria-pressed=\"false\"><svg class=\"ico\" aria-hidden=\"true\"><use href=\"#i-cube\"/></svg>3D</button>\n   <button type=\"button\" aria-pressed=\"false\"><svg class=\"ico\" aria-hidden=\"true\"><use href=\"#i-electro\"/></svg>Схемы</button>\n   <button type=\"button\" aria-pressed=\"false\"><svg class=\"ico\" aria-hidden=\"true\"><use href=\"#i-code\"/></svg>Код</button>\n   <button type=\"button\" aria-pressed=\"false\"><svg class=\"ico\" aria-hidden=\"true\"><use href=\"#i-chess\"/></svg>Игры</button>\n  </div>\n  <div class=\"gs-scene\">\n   <button type=\"button\" class=\"gs-shot\" aria-haspopup=\"dialog\" aria-label=\"Открыть изображение на весь экран\">\n    <img decoding=\"async\" alt=\"Ракета над облаками на рассвете\">\n    <span><svg class=\"ico\" aria-hidden=\"true\"><use href=\"#i-focus\"/></svg></span>\n   </button>\n   <div class=\"gs-copy\">\n    <div class=\"gs-pages\" role=\"group\" aria-label=\"Экраны мастерской\"></div>\n    <div aria-live=\"polite\" aria-atomic=\"true\">\n     <h3>Иллюстрация по описанию</h3>\n     <p>«Нарисуй ракету над облаками на рассвете. Внизу — космодром у моря».</p>\n    </div>\n    <button type=\"button\" class=\"btn main\" data-launch=\"ai\">Попробовать ИИ</button>\n   </div>\n  </div>\n </div>\n</section>\n<dialog class=\"screenModal\" id=\"gs-modal\" aria-labelledby=\"gs-caption\">\n <div class=\"gs-detail\" tabindex=\"0\"><img decoding=\"async\" alt=\"\"></div>\n <div class=\"gs-tools\">\n  <strong id=\"gs-caption\" aria-live=\"polite\"></strong>\n  <button type=\"button\" id=\"gs-back\" aria-label=\"Предыдущий экран\"><svg class=\"ico\" aria-hidden=\"true\"><use href=\"#i-down\"/></svg></button>\n  <button type=\"button\" id=\"gs-next\" aria-label=\"Следующий экран\"><svg class=\"ico\" aria-hidden=\"true\"><use href=\"#i-down\"/></svg></button>\n  <button type=\"button\" id=\"gs-zoom\">Увеличить</button>\n  <button type=\"button\" id=\"gs-close\" autofocus aria-label=\"Закрыть\"><svg class=\"ico\" aria-hidden=\"true\"><use href=\"#i-close\"/></svg></button>\n </div>\n</dialog>\n";
 const style=document.createElement('style');style.textContent="#tour{padding-block:clamp(36px,4.7vw,80px);background:#fff;color:var(--ink)}\n#tour .sectionTitle{margin:0}\n.gs-modes,.gs-pages,.gs-tools,.gs-modes button,.gs-pages button,.gs-tools button{display:flex;align-items:center}\n.gs-modes{margin:clamp(18px,2vw,34px) 0;gap:8px;flex-wrap:wrap}\n.gs-modes button,.gs-pages button,.gs-tools button{min-height:44px;justify-content:center;gap:9px;font-weight:700;font-size:clamp(15px,1.13vw,18px);color:#24475e;border-radius:12px;padding:0 clamp(16px,1.6vw,27px);background:#eef6fa}\n.gs-modes .ico{width:21px;height:21px}\n.gs-modes button:hover,.gs-pages button:hover,.gs-tools button:hover{background:#d6ebf7;color:var(--blue)}\n.gs-modes button[aria-pressed=true]{background:var(--blue);color:white}\n.gs-scene{display:grid;grid-template-columns:minmax(0,58fr) minmax(0,37fr);align-items:center;gap:5%}\n.gs-shot{width:100%;display:block;position:relative;border-radius:clamp(12px,1.5vw,22px);aspect-ratio:16/9;overflow:hidden;background:#eef4f8;isolation:isolate;cursor:zoom-in;box-shadow:0 0 0 1px #175c8922}\n.gs-shot img{position:absolute;inset:0;display:block;width:100%;height:100%;object-fit:contain}\n.gs-shot span{display:grid;place-items:center;position:absolute;bottom:14px;right:14px;background:#fff;color:#0b3558;width:44px;height:44px;border-radius:12px;box-shadow:0 4px 14px #0728461f}\n.gs-shot:hover span{background:var(--blue);color:#fff}\n.gs-pages{gap:18px;margin-bottom:clamp(12px,1.65vw,26px)}\n.gs-pages button{border-radius:0;background:none;padding:0;border-bottom:3px solid transparent}\n.gs-pages button:hover,.gs-pages button[aria-pressed=true]{background:none;color:var(--blue);border-color:currentColor}\n.gs-copy h3{font:700 clamp(26px,2.72vw,46px)/1.1 var(--display);text-wrap:balance;letter-spacing:-.04em;margin:0}\n.gs-copy p{max-width:38ch;color:#354e60;font-size:clamp(16px,1.28vw,20px);line-height:1.5;margin:clamp(12px,1.2vw,20px) 0 clamp(18px,1.9vw,28px);text-wrap:pretty}\n.gs-copy .btn{min-height:46px}\n#tour button:focus-visible,#gs-modal :focus-visible,#projects :focus-visible{outline:3px solid #0877b3;outline-offset:3px}\n#gs-modal{width:min(96vw,1720px);max-width:96vw;max-height:96dvh;color:#0b3558;background:white;border:0;padding:12px;border-radius:18px;margin:auto}\n#gs-modal::backdrop{background:#03213bcf}\n.gs-detail{overflow:auto;max-height:calc(96dvh - 94px);border-radius:11px;overscroll-behavior:contain}\n.gs-detail img{display:block;width:100%;max-height:calc(96dvh - 94px);object-fit:contain}\n.gs-detail.gs-large img{max-width:none;max-height:none;width:max(150%,1120px)}\n.gs-tools{margin-top:12px;gap:8px}\n.gs-tools strong{margin-right:auto;padding-left:6px;font-size:16px}\n.gs-tools button{min-width:44px;padding:0;font-size:15px}\n#gs-zoom{min-width:114px}\n#gs-back .ico{transform:rotate(90deg)}\n#gs-next .ico{transform:rotate(-90deg)}\n@media(max-width:920px){\n .gs-modes{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:6px}\n .gs-modes button{padding:0;gap:6px}\n .gs-scene{grid-template-columns:minmax(0,55fr) minmax(0,42fr);gap:3%}\n .gs-pages{gap:12px}\n}\n@media(max-width:760px){\n .gs-scene{display:block}\n .gs-modes{grid-template-columns:repeat(3,minmax(0,1fr));margin:16px 0}\n .gs-modes button{font-size:14px;border-radius:10px}\n .gs-modes .ico{width:18px;height:18px}\n .gs-shot span{bottom:8px;right:8px;width:40px;height:40px}\n .gs-pages{margin:8px 0 14px;gap:20px}\n .gs-copy .btn{width:100%;justify-content:center}\n .gs-copy p{max-width:none;margin:10px 0 16px;font-size:15px}\n #gs-modal{padding:8px}\n .gs-detail,.gs-detail img{max-height:calc(96dvh - 132px)}\n .gs-tools{flex-wrap:wrap;gap:6px;justify-content:center}\n .gs-tools strong{width:100%;text-align:center;padding:0;font-size:14px;line-height:18px}\n .gs-tools button{flex:1}\n}\n@media(max-width:355px){.gs-modes button{font-size:13px;gap:4px}.gs-modes .ico{width:16px;height:16px}}\n";document.head.append(style);
 (() => {
 const $ = selector => document.querySelector(selector);
 const groups = [
  ['ai','Попробовать ИИ',[
   ['Результат','skylaunch.webp','Иллюстрация по описанию','«Нарисуй ракету над облаками на рассвете. Внизу — космодром у моря».','Взлёт ракеты над облаками на рассвете'],
   ['Запрос','illustration.jpg','Как задать сцену','Опиши главный объект, место и освещение. В мастерской можно сменить сюжет и сравнить результаты.','Пример запроса и результат в мастерской ИИ']
  ]],
  ['robot','Собрать робота',[
   ['Сборка','lab-robot-ev3.webp','Робот из деталей EV3','Рассмотри, как соединены блок управления, моторы и колёса. Попробуй собрать свою модель на шасси TT.','Сборка робота EV3'],
   ['Шасси','lab-parts-list.webp','Привод для робота','Выбери детали в каталоге, установи моторы и закрепи колёса на шасси.','Каталог деталей для шасси TT'],
   ['Поле','lab-field.webp','Испытательный заезд','Проверь, как робот проходит повороты. Меняй скорость колёс, чтобы точнее держать курс.','Поле для испытаний робота']
  ]],
  ['cad','Попробовать CAD',[
   ['Модель','three-d-bus.webp','Автобус из простых форм','Начни с корпуса, добавь колёса и окна. Поверни сцену, чтобы проверить, как детали стыкуются.','Модель автобуса в 3D-редакторе'],
   ['Размеры','direct-manipulation-desktop.webp','Деталь по размеру','Потяни за маркер, чтобы изменить пропорции. Для точной подгонки задай размер числом.','Редактирование размеров детали']
  ]],
  ['electro','Собрать схему',[
   ['Цепь','electronics-simulation.webp','От питания до света','Соедини компоненты проводами. Запусти симуляцию и проверь, проходит ли ток по цепи.','Симуляция электрической цепи'],
   ['Arduino','electronics-blocks.webp','Свет под управлением кода','Подключи светодиоды к плате. Составь из блоков программу, которая будет включать их по очереди.','Программа для Arduino из блоков']
  ]],
  ['code','Попробовать код',[
   ['Python','python-studio.jpg','Рисунок из цикла','Задай длину линии и угол поворота. Повтори эти команды в цикле и посмотри, какой получится узор.','Рисование узора на Python'],
   ['Блоки','lab-s3-program.webp','Маршрут из команд','Соедини блоки движения и поворота. Запусти программу, чтобы увидеть путь робота на поле.','Блочная программа для робота'],
   ['C++','electronics-cpp.webp','Программа для платы','Задай длительность паузы между вспышками светодиода и проверь ритм в симуляторе.','Код на C++ в редакторе Arduino']
  ]],
  ['games','Сыграть в шахматы',[
   ['Шахматы','first-move.jpg','Первый ход','Выбери фигуру и посмотри, куда она может пойти. Попробуй занять центр доски и защитить свои пешки.','Шахматная доска с подсказкой хода'],
   ['Шашки','draughts.jpg','Прорыв в дамки','Сохрани прикрытие на фланге и проведи шашку до последнего ряда. Перед ходом проверь, нет ли обязательного взятия.','Шашки в начале партии']
  ]]
 ];
 const modes = [...document.querySelectorAll('.gs-modes button')];
 const pages = $('.gs-pages'), picture = $('.gs-shot img'), launch = $('.gs-copy .btn');
 const dialog = $('#gs-modal'), zoom = $('#gs-zoom'), detail = $('.gs-detail');
 let active = -1, index = 0, visible = false;
 function choose(section, page = 0) {
  const [kind, label, frames] = groups[section];
  if (section !== active) {
   active = section;
   modes.forEach((btn, i) => btn.setAttribute('aria-pressed', i === active));
   pages.replaceChildren(...frames.map(([name], j) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = name;
    button.onclick = () => choose(section, j);
    return button;
   }));
  }
  index = page;
  [...pages.children].forEach((btn, j) => btn.setAttribute('aria-pressed', j === page));
  const [,file,title,copy,alt] = frames[page];
  $('.gs-copy h3').textContent = title;
  $('.gs-copy p').textContent = copy;
  launch.textContent = kind === 'games' && page ? 'Сыграть в шашки' : label;
  launch.dataset.launch = kind;
  if (kind === 'games') launch.dataset.game = String(page);
  else delete launch.dataset.game;
  if (kind === 'robot' && page !== 2) launch.dataset.view = 'assembly';
  else delete launch.dataset.view;
  picture.alt = alt;
  if (visible || dialog.open) picture.src = file;
  if (dialog.open) updateDialog();
 }
 function updateDialog() {
  const [,file,,,alt] = groups[active][2][index];
  $('.gs-detail img').src = file;
  $('.gs-detail img').alt = alt;
  $('#gs-caption').textContent = alt;
  detail.classList.remove('gs-large');
  detail.scrollTo(0,0);
  zoom.textContent = 'Увеличить';
 }
 function change(step) {
  let group = active, page = index + step;
  if (page < 0) {
   group = (group + groups.length - 1) % groups.length;
   page = groups[group][2].length - 1;
  } else if (page >= groups[group][2].length) {
   group = (group + 1) % groups.length;
   page = 0;
  }
  choose(group,page);
 }
 modes.forEach((mode,i) => mode.onclick = () => choose(i));
 $('.gs-shot').onclick = () => { dialog.showModal(); updateDialog() };
 $('#gs-next').onclick = () => change(1);
 $('#gs-back').onclick = () => change(-1);
 $('#gs-close').onclick = () => dialog.close();
 zoom.onclick = () => {
  const large = detail.classList.toggle('gs-large');
  zoom.textContent = large ? 'Уместить' : 'Увеличить';
  if (large) detail.focus({preventScroll:true});
 };
 dialog.addEventListener('keydown', e => {
  if (detail.classList.contains('gs-large') && e.target === detail) return;
  if (['ArrowRight','ArrowLeft'].includes(e.key)) {
   e.preventDefault();
   change(e.key === 'ArrowRight' ? 1 : -1);
  }
 });
 dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close() });
 if ('IntersectionObserver' in window) {
  const observer = new IntersectionObserver(([entry]) => {
   if (!entry.isIntersecting) return;
   visible = true;
   picture.src = groups[active][2][index][1];
   observer.disconnect();
  });
  observer.observe($('.gs-shot'));
 } else visible = true;
 choose(0);
})();

};
