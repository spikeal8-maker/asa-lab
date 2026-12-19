window.asaModules["ai"]=function(){
document.getElementById("demo-ai").innerHTML="<div class=\"asm-app\">\n <div class=\"asm-mini\">\n  <select aria-label=\"Формат результата\"><option>Картинка</option><option>Видео</option><option>3D-модель</option><option>Текст</option><option>Код</option><option>Сайт</option><option>Игра</option></select>\n  <button class=\"asm-tip\" type=\"button\">Что даёт Ø 65 мм?</button>\n </div>\n <div class=\"asm-tabs\" role=\"group\" aria-label=\"Формат результата\">\n  <button type=\"button\" aria-pressed=\"true\"><svg class=\"ico\" viewBox=\"0 0 24 24\"><rect x=\"3\" y=\"3\" width=\"18\" height=\"18\" rx=\"3\"/><circle cx=\"9\" cy=\"9\" r=\"1.6\"/><path d=\"m4 18 5-5 3 3 5-6 4 4\"/></svg>Картинка</button>\n  <button type=\"button\" aria-pressed=\"false\"><svg class=\"ico\" viewBox=\"0 0 24 24\"><rect x=\"2\" y=\"5\" width=\"14\" height=\"14\" rx=\"3\"/><path d=\"m16 10 6-4v12l-6-4z\"/></svg>Видео</button>\n  <button type=\"button\" aria-pressed=\"false\" aria-label=\"3D-модель\"><svg class=\"ico\" viewBox=\"0 0 24 24\"><path d=\"M12 2 3 7v10l9 5 9-5V7zM3 7l9 5 9-5m-9 5v10\"/></svg>3D</button>\n  <button type=\"button\" aria-pressed=\"false\"><svg class=\"ico\" viewBox=\"0 0 24 24\"><path d=\"M4 7V4h16v3M12 4v16m-4 0h8\"/></svg>Текст</button>\n  <button type=\"button\" aria-pressed=\"false\"><svg class=\"ico\" viewBox=\"0 0 24 24\"><path d=\"m7 7-5 5 5 5m10-10 5 5-5 5M15 3 9 21\"/></svg>Код</button>\n  <button type=\"button\" aria-pressed=\"false\"><svg class=\"ico\" viewBox=\"0 0 24 24\"><rect x=\"2\" y=\"4\" width=\"20\" height=\"16\" rx=\"3\"/><path d=\"M3 10h18M6 7h.1M9 7h.1M9 11v8\"/></svg>Сайт</button>\n  <button type=\"button\" aria-pressed=\"false\"><svg class=\"ico\" viewBox=\"0 0 24 24\"><path d=\"M8 6h8c3 0 4 2 5 6l1 5a2 2 0 0 1-3 2l-3-3H8l-3 3a2 2 0 0 1-3-2l1-5c1-4 2-6 5-6ZM6 11h4m-2-2v4m7-1h.1m2-2h.1\"/></svg>Игра</button>\n </div>\n <div class=\"asm-creative\">\n  <div class=\"asm-view\">\n   <img hidden loading=\"lazy\" class=\"asm-future\" data-src=\"orbitday.webp\" alt=\"Спутник на орбите Земли\"><img hidden loading=\"lazy\" class=\"asm-rocket\" data-src=\"skylaunch.webp\" alt=\"Белая ракета над облаками\">\n   <img hidden class=\"asm-robot\" data-src=\"tt-concept.webp\" alt=\"Робот TT с Arduino и дальномером\">\n   <span class=\"asm-badge\">Пример</span>\n   <canvas class=\"asm-main\" role=\"img\" aria-label=\"Пример результата\"></canvas>\n   <article hidden class=\"asm-text\"><h3></h3><p></p><p></p></article>\n   <div hidden class=\"asm-code\"><pre></pre><output></output></div>\n   <iframe class=\"asm-site\" hidden sandbox=\"\" title=\"Интерактивный пример сайта\"></iframe>\n   <button hidden type=\"button\" class=\"asm-catch\" aria-label=\"Поймать звезду\"><svg width=\"30\" height=\"30\" viewBox=\"0 0 32 32\" fill=\"#F2A51A\"><path d=\"M16 0Q16 16 32 16Q16 16 16 32Q16 16 16 0Z\"/></svg></button>\n   <div class=\"asm-actions\"></div><div class=\"asm-guide\" role=\"status\"></div>\n  </div>\n  <div class=\"asm-editor\">\n   <div class=\"asm-expert\"><img width=\"36\" height=\"36\" src=\"asa-icon-ai.webp\" alt=\"\"><div><b>Совет по проекту TT</b><button type=\"button\" class=\"asm-tip\">Что даёт Ø 65 мм?</button></div></div>\n   <div class=\"asm-examples\">\n    <b>Тема</b>\n    <select aria-label=\"Выбрать тему\"><option value=\"2\">Робот TT</option><option value=\"0\">Ракета</option><option value=\"1\">Спутник</option></select>\n    <div class=\"asm-picks\" role=\"group\" aria-label=\"Выбери пример\"><button type=\"button\" aria-pressed=\"true\">Ракета</button><button type=\"button\" aria-pressed=\"false\">Спутник</button><button type=\"button\" aria-pressed=\"false\">Робот TT</button></div>\n   </div>\n   <label class=\"asm-settings\"><span>Стиль</span><select aria-label=\"Настроить пример\"></select></label>\n   <div class=\"asm-compose\">\n    <div><label for=\"asm-input\">Запрос для ИИ</label><button type=\"button\" class=\"asm-reset\" hidden>Вернуть пример</button></div>\n    <textarea id=\"asm-input\" rows=\"3\" maxlength=\"1200\" autocapitalize=\"sentences\" placeholder=\"Опиши, что хочешь создать\"></textarea>\n   </div>\n   <div class=\"asm-controls\">\n    <a class=\"asm-launch\" href=\"/#/sign-in\"><span>Скопировать и открыть чат</span><svg class=\"ico\" viewBox=\"0 0 24 24\"><path d=\"M5 19 19 5M5 5h14v14\"/></svg></a>\n    <button type=\"button\" class=\"asm-copy\" title=\"Только скопировать запрос\" aria-label=\"Скопировать запрос\"><svg class=\"ico\" viewBox=\"0 0 24 24\"><rect x=\"8\" y=\"8\" width=\"12\" height=\"13\" rx=\"2\"/><path d=\"M5 16H4a1 1 0 0 1-1-1V5a2 2 0 0 1 2-2h10a1 1 0 0 1 1 1v1\"/></svg></button>\n   </div>\n   <p class=\"asm-status\" role=\"status\">Для генерации вставь запрос в чат ASA Lab.</p>\n  </div>\n </div>\n <div class=\"asm-reply\" hidden>\n  <div><img src=\"asa-icon-ai.webp\" width=\"36\" height=\"36\" alt=\"\"><strong>Разбор схемы</strong><small>Локальная подсказка</small></div>\n  <p class=\"asm-question\"></p>\n  <p class=\"asm-answer\"></p>\n  <a class=\"asm-continue\" href=\"/#/sign-in\">Скопировать вопрос и открыть чат</a>\n  <div class=\"asm-back\"><button type=\"button\">Вернуться к схеме</button><button type=\"button\">К примерам</button></div>\n </div>\n</div>\n";
 const style=document.createElement('style');style.textContent="#demo-ai{container:asmdeck / inline-size;background:#fff;min-width:0}\n#demo-ai .asm-app{display:grid;grid-template-rows:auto 1fr;grid-template-columns:minmax(0,1fr);min-width:0;width:100%;height:100%;min-height:0;color:var(--ink);text-align:left;font:400 1rem/1.4 var(--display);letter-spacing:0;background:white;isolation:isolate;overflow:auto}\n#demo-ai .asm-app [hidden]{display:none!important}\n#demo-ai .asm-app :focus-visible{outline:2px solid var(--asa-amber-500);outline-offset:-3px}\n#demo-ai .asm-tabs{display:flex;justify-content:space-between;align-items:stretch;margin:0 16px;gap:2px;border-bottom:1px solid var(--border)}\n#demo-ai .asm-tabs button{min-height:54px;display:flex;align-items:center;justify-content:center;gap:6px;padding:4px 7px 1px;flex:1 1 auto;border-bottom:3px solid transparent;white-space:nowrap;font-size:clamp(14px,1.9cqw,16px);font-weight:650}\n#demo-ai .asm-tabs button:hover{color:var(--blue);background:var(--paper)}\n#demo-ai .asm-tabs button[aria-pressed=true]{color:var(--blue);border-color:var(--aqua)}\n#demo-ai .asm-creative{--side:clamp(15px,2.3cqw,26px);display:grid;align-items:stretch;grid-template-columns:minmax(0,1fr) minmax(282px,39%);gap:var(--side);padding:var(--side);min-height:448px;min-width:0}\n#demo-ai .asm-view{position:relative;border-radius:14px;isolation:isolate;min-height:0;overflow:hidden;background:var(--paper)}\n#demo-ai .asm-view canvas,#demo-ai .asm-view iframe{width:100%;height:100%;display:block;border:none;position:absolute;inset:0}\n#demo-ai .asm-actions{position:absolute;top:10px;right:10px;display:flex;gap:6px}\n#demo-ai .asm-actions button,#demo-ai .asm-actions a{display:flex;align-items:center;justify-content:center;gap:5px;min-width:44px;height:44px;padding:0 10px;border-radius:10px;background:#fffffff5;color:var(--ink);border:1px solid #DCE3E8;box-shadow:0 3px 12px #0b355816;backdrop-filter:blur(8px);font-size:14px;font-weight:650}\n#demo-ai .asm-actions button:hover,#demo-ai .asm-actions a:hover{background:var(--paper);color:var(--blue)}\n#demo-ai .asm-guide{position:absolute;bottom:12px;left:0;width:100%;font-size:14px;color:#EDF7FC;pointer-events:none;text-align:center}\n#demo-ai .asm-text,#demo-ai .asm-code{position:absolute;inset:0;padding:18px;overflow:auto;overflow-wrap:anywhere;background:var(--paper);color:var(--ink);line-height:1.55}\n#demo-ai .asm-text h3{font-size:clamp(21px,3.2cqw,30px);line-height:1.12;letter-spacing:-.04em;margin:5px 40px 16px 0}\n#demo-ai .asm-text p{margin:0 0 10px;font-size:clamp(14px,1.9cqw,16px)}\n#demo-ai .asm-code{display:flex;flex-direction:column;padding-top:60px;gap:12px}\n#demo-ai .asm-code pre{margin:0;white-space:pre-wrap;font:400 clamp(13px,1.75cqw,16px)/1.5 var(--mono)}\n#demo-ai .asm-code output{color:var(--blue);font-weight:700}\n#demo-ai .asm-catch{position:absolute;display:grid;place-items:center;width:50px;height:50px;border-radius:50%;transform:translate(-50%,-50%);background:#F2A51A1a;border:1px solid #F2A51A80;box-shadow:0 0 20px #F2A51A40;touch-action:manipulation;color:#F2A51A}\n#demo-ai .asm-catch svg{filter:drop-shadow(0 0 7px #F2A51A)}\n#demo-ai .asm-catch:hover{background:#F2A51A45}\n#demo-ai .asm-catch:before{content:\"\";position:absolute;inset:-4px;border:1px solid #F2A51A;border-radius:50%;animation:asmRadar 1.4s ease-out infinite}\n@keyframes asmRadar{0%{transform:scale(.8);opacity:1}100%{transform:scale(1.45);opacity:0}}\n@media(prefers-reduced-motion:reduce){#demo-ai .asm-catch:before{animation:none}}\n#demo-ai .asm-editor{display:flex;flex-direction:column;justify-content:center;gap:clamp(10px,1.35cqw,14px);min-width:0;padding-block:2px}\n#demo-ai .asm-examples,#demo-ai .asm-compose>div,#demo-ai .asm-settings{display:flex;align-items:center;justify-content:space-between;gap:4px;font-size:14px;font-weight:650}\n#demo-ai .asm-picks{display:flex;border:1px solid var(--border);border-radius:10px;background:#f4f6fa;padding:2px}\n#demo-ai .asm-picks button{font-size:14px;min-height:36px;padding:4px 11px;color:#395877;border-radius:8px}\n#demo-ai .asm-picks button[aria-pressed=true]{background:#fff;color:var(--blue);box-shadow:0 1px 5px #0b355822}\n#demo-ai .asm-picks button:hover{color:var(--blue)}\n#demo-ai .asm-settings select{border:1px solid var(--border);border-radius:10px;padding:6px 12px;color:var(--ink);font-size:14px;background-color:#fff;min-height:40px;width:168px;cursor:pointer}\n#demo-ai .asm-compose{display:flex;flex-direction:column;gap:6px;flex:1 1 136px;max-height:220px;min-height:132px}\n#demo-ai .asm-compose>div{min-height:24px}\n#demo-ai .asm-compose .asm-reset{font-size:12px;font-weight:600;color:var(--blue);min-height:24px}\n#demo-ai .asm-compose .asm-reset:hover{text-decoration:underline}\n#demo-ai .asm-compose textarea{flex:1;width:100%;resize:none;border:1px solid #bfd3e0;border-radius:12px;background:#f8fcfe;color:var(--text);padding:11px 13px;font:400 clamp(15px,2cqw,16px)/1.47 var(--display);min-height:0}\n#demo-ai .asm-compose textarea:focus{outline:2px solid #0877b342;border-color:var(--blue);outline-offset:0;background:#fff}\n#demo-ai .asm-controls{display:flex;gap:7px}\n#demo-ai .asm-launch,#demo-ai .asm-copy,#demo-ai .asm-back button{display:flex;align-items:center;justify-content:center;gap:7px;min-height:45px;border-radius:11px;color:white;font-size:clamp(13px,1.78cqw,15px);font-weight:650;line-height:1.2;letter-spacing:-.02em}\n#demo-ai .asm-launch{flex:1;background:var(--blue);padding-inline:6px;text-align:center}\n#demo-ai .asm-launch .ico{width:17px}\n#demo-ai .asm-copy{width:45px;flex:none;background:var(--paper);color:var(--blue)}\n#demo-ai .asm-launch:hover,#demo-ai .asm-back button:first-child:hover{background:#096997}\n#demo-ai .asm-copy:hover,#demo-ai .asm-back button:nth-child(2):hover{background:#d7ecf7}\n#demo-ai .asm-status{font-size:13px;line-height:1.42;margin:-4px 0 0;color:#486478;min-height:2.84em}\n#demo-ai .asm-reply{padding:clamp(16px,4cqw,36px);display:flex;flex-direction:column;justify-content:center;gap:20px;min-height:420px;overflow-wrap:anywhere}\n#demo-ai .asm-reply>div{display:flex;flex-wrap:wrap;gap:10px;align-items:center}\n#demo-ai .asm-reply strong{font-size:21px;letter-spacing:-.025em}\n#demo-ai .asm-reply small{color:#486478}\n#demo-ai .asm-question{background:var(--paper);padding:16px 19px;border-radius:16px 16px 3px;align-self:flex-end;max-width:min(92%,58ch);white-space:pre-wrap}\n#demo-ai .asm-answer{max-width:60ch;white-space:pre-wrap}\n#demo-ai .asm-back button{background:var(--blue);padding:8px 16px}\n#demo-ai .asm-back button:nth-child(2){background:var(--paper);color:var(--blue)}\n\n#demo-ai .asm-mini,#demo-ai .asm-examples select{display:none}\n#demo-ai .asm-badge{position:absolute;z-index:1;pointer-events:none;left:12px;top:12px;padding:6px 11px;border-radius:8px;background:#ffffffed;border:1px solid #d2e4ef;font-size:13px;font-weight:650;color:#164661}\n#demo-ai .asm-expert{display:flex;gap:12px;align-items:center;justify-content:flex-start;background:linear-gradient(105deg,#ecf9fa,#f2f7ff);border-radius:12px;padding:10px 14px}\n#demo-ai .asm-expert b{font-size:13px;color:#335474;display:block}\n#demo-ai .asm-tip{color:#006da3;font-size:16px;font-weight:700;letter-spacing:-.03em;text-align:left;padding:4px 0}\n#demo-ai .asm-tip:hover{text-decoration:underline;text-underline-offset:4px}\n#demo-ai .asm-picks button:nth-child(3){order:-1}\n#demo-ai .asm-app[data-reply=true]{grid-template-rows:auto}\n#demo-ai .asm-continue{background:#f1f8fc;color:#086a9b;border-radius:10px;font-weight:bold;display:flex;align-items:center;max-width:100%;width:max-content;text-align:center;font-size:14px;min-height:44px;padding:8px 14px}\n#demo-ai .asm-continue:hover{background:#def3fe}\n#demo-ai .asm-reply{gap:clamp(11px,2cqw,19px);max-width:840px;margin:auto;min-height:408px}\n#demo-ai .asm-back button{font-size:15px}\n#demo-ai .asm-settings select,#demo-ai .asm-mini select,#demo-ai .asm-examples select{border:1px solid #c5deee;border-radius:10px;min-width:0;font:600 14px/1.2 var(--display);padding:7px 27px 7px 11px;background-color:#fff;color:#174262;cursor:pointer}\n#demo-ai .asm-settings select{width:min(150px,58%)}\n#demo-ai .asm-guide{font-weight:600;text-shadow:0 2px 7px #051e2dbd}\n#demo-ai .asm-status{line-height:1.32;min-height:2.64em}\n@container asmdeck (max-width:790px){\n #demo-ai .asm-examples>b{display:none}\n #demo-ai .asm-picks{width:100%;display:flex}\n #demo-ai .asm-picks button{flex:auto}\n #demo-ai .asm-tabs{margin:0 8px}\n #demo-ai .asm-tabs button{padding-inline:4px;font-size:13px}\n #demo-ai .asm-tabs .ico{width:16px;height:16px}\n}\n@container asmdeck (max-width:625px){\n #demo-ai .asm-tabs,#demo-ai .asm-expert,#demo-ai .asm-picks,#demo-ai .asm-settings>span{display:none}\n #demo-ai .asm-mini{display:grid;grid-template-columns:1fr auto;gap:8px;padding:6px 9px 0}\n #demo-ai .asm-mini select{min-height:44px;width:100%}\n #demo-ai .asm-tip{background:#eaf6fd;border-radius:10px;padding:6px 11px;min-height:44px;font-size:14px}\n #demo-ai .asm-creative{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(clamp(145px,30svh,235px),1fr) auto;gap:8px;padding:8px 9px 10px;min-height:0}\n #demo-ai .asm-view{border-radius:10px}\n #demo-ai .asm-editor{padding:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}\n #demo-ai .asm-settings select,#demo-ai .asm-examples select{display:block;width:100%;font-size:14px;padding-left:9px;min-width:0;min-height:44px}\n #demo-ai .asm-settings,#demo-ai .asm-examples{min-width:0}\n #demo-ai .asm-compose,#demo-ai .asm-controls,#demo-ai .asm-status{grid-column:1/-1}\n #demo-ai .asm-compose{gap:2px;height:102px;min-height:0}\n #demo-ai .asm-compose textarea{font-size:16px;line-height:1.29;padding:6px 10px}\n #demo-ai .asm-status{font-size:12px;margin:0;min-height:0}\n #demo-ai .asm-controls .asm-launch{font-size:14px}\n #demo-ai .asm-text{padding:10px 14px}\n #demo-ai .asm-text h3{font-size:18px;margin-bottom:10px}\n #demo-ai .asm-code{padding:53px 12px 8px;gap:5px}\n #demo-ai .asm-code pre{font-size:13px;line-height:1.35}\n #demo-ai .asm-actions{right:6px;top:6px}\n #demo-ai .asm-actions button,#demo-ai .asm-actions a{font-size:13px;padding-inline:8px}\n #demo-ai .asm-guide{font-size:12px;bottom:8px}\n #demo-ai .asm-reply{font-size:14px;gap:12px;min-height:360px;justify-content:flex-start}\n #demo-ai .asm-question{padding:10px 14px}\n #demo-ai .asm-badge{top:6px;left:6px;padding:4px 8px;font-size:12px}\n #demo-ai .asm-back button{font-size:14px;padding:8px 11px}\n}\n@container asmdeck (max-width:339px){\n #demo-ai .asm-controls .asm-launch{font-size:13px;gap:3px}\n #demo-ai .asm-settings select,#demo-ai .asm-examples select,#demo-ai .asm-mini select,#demo-ai .asm-tip{font-size:13px}\n #demo-ai .asm-tip{padding:5px 7px}\n}\n@media(max-width:625px) and (max-height:740px){\n #demo-ai .asm-creative{grid-template-rows:minmax(clamp(135px,calc(100svh - 488px),188px),1fr) auto}\n #demo-ai .asm-compose{height:88px}\n #demo-ai .asm-compose textarea{padding:7px 9px}\n}\n";document.head.append(style);

(()=>{
 const root=document.getElementById('demo-ai'), q=s=>root.querySelector(s), main=q('.asm-main'),g=main.getContext('2d'),view=q('.asm-view'),actions=q('.asm-actions'),guide=q('.asm-guide'),site=q('.asm-site'),text=q('.asm-text'),target=q('.asm-catch'),picks=[...root.querySelectorAll('.asm-picks button')],tabs=[...root.querySelectorAll('.asm-tabs button')];
 const art=[q('.asm-rocket'),q('.asm-future'),q('.asm-robot')], presets=['Ракета «Вектор»','Спутник «Мираж»','Робот TT'];
 const topic=q('.asm-examples select'),format=q('.asm-mini select'),tips=[...root.querySelectorAll('.asm-tip')],badge=q('.asm-badge'),continueLink=q('.asm-continue');
 const prompts=[
 ['Нарисуй ракету над облаками на рассвете. Внизу — космодром у моря.','Нарисуй спутник с синими солнечными батареями над Землёй на восходе.','Покажи робота TT с Arduino, ультразвуковым дальномером и жёлтыми колёсами на тёмном столе.'],
 ['Покажи ракету со всех сторон на фоне звёзд. Длина ролика — пять секунд.','Сними короткий облёт спутника с раскрытыми солнечными батареями на фоне звёзд.'],
 ['Сделай 3D-модель ракеты с двумя иллюминаторами и красными стабилизаторами.','Собери модель спутника с антенной и двумя солнечными батареями.'],
 ['Напиши начало рассказа о том, как команда запускает ракету со спутником.','Расскажи, как экспедиция передаёт карту кратера через спутник.'],
 ['Напиши программу обратного отсчёта от 5 до 1 с паузой в секунду. Выведи «Старт!».','Покажи 5 сообщений о приёме сигнала со спутника с интервалом в секунду. Нумеруй их с единицы.'],
 ['Сделай страницу о запуске ракеты «Вектор» с иллюстрацией и описанием проекта.','Создай сайт спутника «Мираж». Добавь снимок с орбиты и блок о миссии.'],
 ['Придумай игру для экипажа ракеты. Нужно поймать семь звёзд на время.','Сделай игру для оператора спутника. Пусть он отмечает семь звёзд на карте как можно быстрее.']
 ];
 const editor=q('#asm-input'),setting=q('.asm-settings select'),compose=q('.asm-creative'),reply=q('.asm-reply'),reset=q('.asm-reset'),status=q('.asm-status'),program=q('.asm-code'),originalStatus=status.textContent;
 const options=[
   ['Стиль','Фото','Кинопостер','Монохром'],
   ['Длина','5 секунд','8 секунд','12 секунд'],
   ['Цвет','Красный','Синий','Оранжевый'],
   ['Жанр','Рассказ','Репортаж'],
   ['Язык','Python','JavaScript'],
   ['Оформление','Тёмное','Светлое'],
   ['Цель','7 звёзд','12 звёзд','20 звёзд']
 ];
 let drafts=new Map(),styles=Array(15).fill(0),help=null,modifier=0,seconds=5,goal=7,codeTimer=0;
 function index(){return preset===2?14:mode*2+preset}
 function base(){
  const name=options[mode][modifier+1],p=prompts[mode][preset];
  switch(mode){
   case 0:return p+[' Сделай изображение фотореалистичным.',' Оформи как кинопостер с названием «'+(['Вектор','Мираж','Робот TT'][preset])+'».',' Сделай снимок чёрно-белым.'][modifier];
   case 1:return p.replace(' Длина ролика — пять секунд.','')+' Продолжительность — '+name+'.';
   case 2:return p.replace('красными ','')+' Цвет акцентов — '+name.toLowerCase()+'.';
   case 3:return modifier?p.replace('Напиши начало рассказа','Подготовь репортаж').replace('Расскажи, как','Подготовь репортаж о том, как'):p;
   case 4:return p+' Используй '+name+'.';
   case 5:return p+' '+name+' оформление.';
   case 6:return p.replace('семь звёзд',name);
  }
 }
 // A few directly supported parameters control the local previews. Nothing is sent to a provider.
 const patterns=[
  [/фотореали|фотограф/i,/кинопостер|афиш|плакат/i,/монохром|черно.бел|чёрно.бел/i],
  [/(?:^|\D)5\s*(?:с|сек)/i,/8\s*(?:с|сек)/i,/12\s*(?:с|сек)/i],
  [/красн/i,/син(?:и|я|е)/i,/оранжев/i],
  [/рассказ/i,/репортаж/i],
  [/python|питон/i,/javascript|\bjs\b/i],
  [/т[её]мн/i,/светл/i],
  [/(?:^|\D)7\s*зв/i,/12\s*зв/i,/20\s*зв/i]
 ];
 function customTitle(value){
  if(![0,1,3,5,6].includes(mode)||(mode===0&&styles[index()]!==1))return '';
  const title=value?.match(/[«"“]([^»"”\n]{1,38})[»"”]/)?.[1]?.trim();
  return title&&title!==(['Вектор','Мираж','Робот TT'][preset])?title:''
 }
 function syncPrompt(){
  const changed=drafts.has(index());
  reset.hidden=!changed;
  const local=customTitle(editor.value)?'Название обновлено.':patterns[mode][modifier].test(editor.value)?'В примере учтён параметр «'+options[mode][modifier+1]+'».':'';
  status.textContent=!changed?([1,3,5,6].includes(mode)||(mode===0&&modifier===1)?'Измени название в «кавычках» и вставь запрос в чат.':originalStatus):(local||'Готовый пример.')+' Вставь запрос в чат ASA Lab.';
 }
 function styleEditor(){
  modifier=styles[index()];
  seconds=[5,8,12][modifier];goal=[7,12,20][modifier];
  q('.asm-settings span').textContent=options[mode][0];setting.setAttribute('aria-label',options[mode][0]+' примера');
  setting.replaceChildren(...options[mode].slice(1).map(item=>new Option(item,item)));
  setting.selectedIndex=modifier;editor.value=drafts.get(index())??base();syncPrompt()
 }
 editor.oninput=()=>{
  const raw=editor.value;
  if(raw===base())drafts.delete(index());else drafts.set(index(),raw);
  const found=patterns[mode].findIndex(pattern=>pattern.test(raw));
  const personal=customTitle(raw)||presets[preset];
  if((found>=0&&modifier!==found)||personal!==theme){
   const start=editor.selectionStart,end=editor.selectionEnd,y=editor.scrollTop;
   if(found>=0)styles[index()]=found;
   render();editor.setSelectionRange(start,end);editor.scrollTop=y
  }else syncPrompt();
 };
 reset.onclick=()=>{drafts.delete(index());render();editor.focus()};
 setting.onchange=()=>{styles[index()]=setting.selectedIndex;render()};
 const icon='<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 15v5h16v-5M12 3v12m-5-5 5 5 5-5"/></svg>';
 let visible=true,repaint=0;
 let mode=0,preset=2,theme=presets[2],rocket=false,W=1,H=1,t=0,angle=-.42,tilt=.32,frame=0,active=false,ready=false,drag=null,running=true,phase=0,url='',recording,stream,session=0,score=0,startAt=0,endTime='',mesh=[],faces=[];
 const cssFont=(size,bold=true)=>[bold?700:400,size+'px','Inter,Arial,sans-serif'].join(' ');

 function act(name,fn,compact=false){
  const b=document.createElement('button');b.type='button';b.title=name;b.setAttribute('aria-label',name);if(compact)b.innerHTML=icon;else b.textContent=name;b.onclick=()=>fn(b);actions.append(b);return b;
 }
 function download(blob,name){
  if(!blob){guide.textContent='Сохранение недоступно в этом браузере';return}
  const u=URL.createObjectURL(blob),a=document.createElement('a');a.href=u;a.download='ASA-'+name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),30000)
 }
 function resize(){
  if(!view.clientWidth||!view.clientHeight)return;
  W=view.clientWidth;H=view.clientHeight;
  if(main.hidden)return;
  const scale=Math.min(Math.max(window.devicePixelRatio||1,1.25),2,1650/Math.max(W,H));
  const w=Math.round(W*scale),h=Math.round(H*scale);
  if(!recording&&(main.width!==w||main.height!==h)){main.width=w;main.height=h}
  g.setTransform(main.width/W,0,0,main.height/H,0,0);draw()
 }
 function label(s,x,y,size,limit=W-32,color='white',center=false){
  g.font=cssFont(size);g.textAlign=center?'center':'left';g.fillStyle=color;g.fillText(s,x,y,limit);
 }
 function sky(){
  const bg=g.createRadialGradient(W*.53,H*.55,0,W*.53,H*.55,W*.65);bg.addColorStop(0,rocket?'#203647':'#35285a');bg.addColorStop(1,'#0a0d18');g.fillStyle=bg;g.fillRect(0,0,W,H);
  for(let j=1;j<118;j++){
   g.fillStyle=['#abaaff88','#adb2d980','#e3eaffde'][j%3];
   g.fillRect((Math.sin(17*j)*1134+2340+t*(j%4))%W,(Math.cos(j*11)*771+921)%H,j%8===0?2:1,j%8===0?2:1)
  }
 }
 function poster(){
   const img=art[preset];if(!img.naturalWidth)return;
   const robot=preset===2;
   const k=robot?Math.min(W/img.naturalWidth,H/img.naturalHeight):Math.max(W/img.naturalWidth,H/img.naturalHeight);
   const w=img.naturalWidth*k,h=img.naturalHeight*k;
   g.save();
   if(modifier===2)g.filter='grayscale(100%)';
   if(modifier===1)g.filter='saturate(135%) contrast(118%)';
   if(robot){
     g.fillStyle='#071413';g.fillRect(0,0,W,H);
     if(h<H-1||w<W-1){
      // A soft backdrop, calculated only when the size or illustration changes.
      g.save();g.filter='blur(16px) brightness(45%)';
      g.drawImage(img,-30,-30,W+60,H+60);g.restore()
     }
   }
   g.drawImage(img,(W-w)/2,(H-h)/2,w,h);g.restore();
   if(modifier===1){
     const grad=g.createLinearGradient(0,H*.44,0,H);grad.addColorStop(0,'#071d3500');grad.addColorStop(1,'#071d35ed');
     g.fillStyle=grad;g.fillRect(0,H*.44,W,H*.56);label(theme,16,H-23,Math.min(W*.08,35),W-32)
   }
 }
 function model(){
  mesh=[];faces=[];
  const block=(x,y,z,w,h,d,c)=>{
   let idx=mesh.length;
   for(let i=0;i<8;i++)mesh.push([x+(i&1?w:-w)/2,y+(i&2?h:-h)/2,z+(i&4?d:-d)/2]);
   for(const a of [[0,2,3,1],[4,5,7,6],[0,4,6,2],[1,3,7,5],[0,1,5,4],[2,6,7,3]])faces.push([a.map(i=>idx+i),c])
  };
  const silver=[239,246,249],dark=[19,50,75],accent=[[209,61,46],[36,86,214],[242,165,26]][mode===2?modifier:0],panel=[8,119,179];
  if(rocket){
   const red=accent,rings=(profile,turn=false,offset=0)=>{
    const n=24,base=mesh.length;
    for(let k=0;k<profile.length;k++){
     const [height,radius,material]=profile[k];
     for(let i=0;i<n;i++){
      const a=Math.PI*2*i/n,x=Math.cos(a)*radius,z=Math.sin(a)*radius;
      mesh.push(turn?[x,offset-z,height]:[x,height,z]);
      if(k>0){const lo=base+(k-1)*n,j=(i+1)%n;faces.push([[lo+i,lo+i+n,lo+j+n,lo+j],material])}
     }
    }
   };
   rings([[-1.42,0.001],[-1.42,.35,dark],[-1.12,.26,dark],[-1.12,.61,panel],[-.91,.61,panel],[-.91,.6,panel],[.86,.6,silver],[.86,.62,red],[.97,.62,red],[1.76,.045,red],[1.78,.001,red]]);
   for(const y of [.42,-.25])rings([[.50,.24],[.63,.24,panel],[.67,.195,panel],[.67,.002,[118,203,231]]],true,y);
   for(let i=0;i<4;i++){
    const a=i*Math.PI/2,base=mesh.length;
    for(const x of [-.062,.062])for(const [z,y] of [[.55,-.52],[1.13,-1.14],[1.13,-1.53],[.55,-1.08]])mesh.push([x*Math.cos(a)+z*Math.sin(a),y,z*Math.cos(a)-x*Math.sin(a)]);
    for(const v of [[3,2,1,0],[4,5,6,7],[0,1,5,4],[1,2,6,5],[2,3,7,6],[3,0,4,7]])faces.push([v.map(j=>base+j),red]);
   }
  }else{
   block(0,0,0,1.38,1.45,1.42,silver);block(0,0,0,1.5,.4,1.54,accent);block(0,0,.8,.88,.88,.29,dark);block(0,0,.96,.58,.58,.08,panel);block(0,0,1.01,.28,.28,.05,accent);
   block(0,1,0,.16,.78,.16,silver);block(0,1.47,0,.77,.14,.77,accent);block(0,-.88,0,.8,.35,.8,dark);
   for(const s of [-1,1]){
    block(s*1.08,0,0,.88,.13,.16,silver);block(2.17*s,0,0,1.84,1.63,.12,dark);
    for(let i=0;i<4;i++)for(let j=0;j<3;j++)block((1.51+.44*i)*s,(j-1)*.52,0,.4,.48,.155,j===1?[71,105,201]:panel);
   }
  }
 }
 function draw3d(){
  sky();
  const u=Math.min(W/(rocket?4.4:7.8),H/(rocket?4.5:4.7)),a=angle+(mode===1?t*Math.PI*2/seconds:0),b=mode===1?.29+Math.sin(t*1.3)*.28:tilt;
  const vec=mesh.map(([x,y,z])=>{let X=x*Math.cos(a)+z*Math.sin(a),Z=z*Math.cos(a)-x*Math.sin(a);return [W/2+u*X,H*.49-u*(y*Math.cos(b)-Z*Math.sin(b)),y*Math.sin(b)+Z*Math.cos(b)]});
  const list=faces.map(([f,c])=>{let v=f.map(i=>vec[i]);return [v,c,v.reduce((s,p)=>s+p[2],0)/4]}).sort((x,y)=>x[2]-y[2]);
  for(const [v,c] of list){
   const [A,B,C]=v,r=B.map((n,i)=>n-A[i]),s=C.map((n,i)=>n-B[i]),nx=r[1]*s[2]-r[2]*s[1],ny=r[2]*s[0]-r[0]*s[2],nz=r[0]*s[1]-r[1]*s[0];
   if(nz>=0)continue;
   const k=.72+.41*(-.55*nx+.66*ny-.5*nz)/Math.hypot(nx,ny,nz);
   g.fillStyle='rgb('+c.map(n=>Math.round(n*k)).join(',')+')';g.strokeStyle=rocket?g.fillStyle:'#0B355888';g.lineWidth=.6;g.beginPath();for(const p of v)g.lineTo(p[0],p[1]);g.closePath();g.fill();g.stroke();
  }
  if(mode===1){label(theme,16,H-23,Math.min(23,W*.055),W-34);g.fillStyle='#F2A51A';g.fillRect(0,H-4,W*((t%seconds)/seconds),4)}
 }
 function draw(){
  if(!ready)return;
  if(mode===0)poster();
  else if(mode<=2)draw3d();
  else if(mode===6){
   sky();label(theme,14,30,17,W-(score===goal?168:85));
   if(score===goal){label('Собрано за '+endTime+' с',W/2,H/2+8,26,W-36,'#F2A51A',true)}
   else label(score+' / '+goal,W-60,30,16,48,'#F2A51A');
  }
 }
 function animate(now){
   frame=0;if(!active||help||mode!==1||!running||(!recording&&(!visible||document.hidden)))return;
   if(!phase||now-phase>=30){
     if(phase)t+=Math.min(.12,(now-phase)/1000);
     phase=now;draw()
   }
   frame=requestAnimationFrame(animate)
 }
 function stopRec(){
  if(recording&&recording.state!=='inactive')recording.stop();
  if(stream)stream.getTracks().forEach(k=>k.stop());recording=null;stream=null
 }
 function rec(b){
  if(recording)return;const own=session;
  try{
   t=0;phase=0;draw();stream=main.captureStream(30);
   const r=recording=new MediaRecorder(stream),chunks=[];
   r.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)};
   r.onstop=()=>{if(own!==session)return;
    if(chunks.length)download(new Blob(chunks,{type:r.mimeType}),'orbit.'+(r.mimeType.includes('mp4')?'mp4':'webm'));
    b.textContent='Скачать '+seconds+' с';b.disabled=false;actions.firstChild.disabled=false
   };
   actions.firstChild.disabled=true;b.disabled=true;b.textContent='Запись…';running=true;actions.firstChild.textContent='Пауза';if(!frame)frame=requestAnimationFrame(animate);
   r.start();setTimeout(()=>{if(r===recording)stopRec()},seconds*1000)
  }catch{stopRec();b.hidden=true;actions.firstChild.disabled=false;guide.textContent='Запись видео недоступна в этом браузере'}
 }
 function article(){
  const a=rocket?['Стартовая площадка опустела. Сквозь лёгкий туман виден красный обтекатель ракеты. Под ним спрятан спутник размером с обувную коробку.','До старта десять секунд. В центре управления слышно, как отсчитывают последние три. На мониторе высота сменилась с нуля на единицу. Кажется, летим!']:['Солнце ушло за гребень скалы. На орбите осталась одна яркая точка — спутник связи. Через три минуты он скроется за горизонтом.','У команды есть ровно столько времени, чтобы отправить домой первую карту кратера. Оператор запускает передатчик. На экране появляется короткая строка «Сигнал принят».'];
  if(modifier){
   a[0]=rocket?'Мы на космодроме. Прямо сейчас со стартовой площадки взлетает «Вектор». Задача команды — доставить спутник на орбиту.':'В центре управления полётами следят за сигналом с «Миража». Экипаж передаёт снимки кратера.';
   a[1]=rocket?'Спустя несколько секунд ракета скрывается в облаках. На экране телеметрии видно, как она набирает скорость.':'И вот первые данные на экране! Весь кратер уместился в одной карте. До потери связи осталось меньше минуты.'
  }
  text.querySelector('h3').textContent=theme;
  [...text.querySelectorAll('p')].forEach((p,i)=>p.textContent=a[i]);text.scrollTop=0;
  act('Скачать текст',()=>download(new Blob([[theme,...a].join('\n\n')],{type:'text/plain;charset=utf-8'}),'story.txt'),true)
 }
 function coding(){
  const line=rocket?'print(i)':'print("Принят сигнал", i)';
  const jsLine=rocket?'console.log(i);':'console.log("Принят сигнал", i);';
  const source=modifier?['let i = '+(rocket?5:1)+';','const tick = () => {','  '+jsLine,'  if ('+(rocket?'--i > 0':'++i <= 5')+')','    setTimeout(tick, 1000);',...(rocket?['  else setTimeout(() =>','    console.log("Старт!"), 1000);']:[]),'};','tick();']:['import time','',rocket?'for i in range(5, 0, -1):':'for i in range(1, 6):','    '+line,'    time.sleep(1)',...(rocket?['print("Старт!")']:[])];
  const output=program.querySelector('output'),code=source.join('\n');program.querySelector('pre').textContent=code;output.textContent='';program.scrollTop=0;
  act('Проверить',b=>{
   clearInterval(codeTimer);let n=0;b.disabled=true;output.textContent='';
   function tick(){
    output.textContent=rocket?(n===5?'Старт!':String(5-n)):'Принят сигнал '+(n+1);
    if(++n===(rocket?6:5)){clearInterval(codeTimer);b.disabled=false;b.textContent='Ещё раз'}
   }
   codeTimer=setInterval(tick,1000);tick();if(output.offsetTop+42>program.clientHeight)program.scrollTop=program.scrollHeight
  });
  act('Скачать код',()=>download(new Blob([code],{type:'text/plain;charset=utf-8'}),modifier?'mission.js':'mission.py'),true);
 }
 function webpage(){
  const pic=art[preset],can=document.createElement('canvas');can.width=960;can.height=Math.round(960*(pic.naturalHeight||540)/(pic.naturalWidth||960));
  if(pic.naturalWidth)can.getContext('2d').drawImage(pic,0,0,can.width,can.height);
  const tmp=document.createElement('span');tmp.textContent=theme;
  let html='<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+tmp.innerHTML+'</title><style>*{box-sizing:border-box}body{margin:0;background:#10121c;color:white;font:16px/1.5 Arial,sans-serif}main{background:linear-gradient(90deg,#10121ce8,#10121c30),url('+can.toDataURL('image/jpeg',.86)+') center/cover;padding:56px 6% 26px;display:flex;flex-direction:column;align-items:start;justify-content:center;min-height:100vh}small{letter-spacing:.16em;color:#F2A51A}h1{font-size:clamp(26px,6vw,82px);line-height:1;letter-spacing:-.045em;overflow-wrap:anywhere;max-width:100%;margin:.38em 0 .6em}summary{cursor:pointer;background:white;color:#161620;border-radius:24px;padding:.55em 1.2em;display:inline-block}p{max-width:440px;background:#10121ccc;padding:12px;border-radius:14px}</style><main><small>'+(rocket?'РАКЕТОСТРОЕНИЕ':'ЭКСПЕДИЦИЯ')+'</small><h1>'+tmp.innerHTML+'</h1><details><summary>О проекте</summary><p>'+(rocket?'Изучаем, как ракета выводит спутник на орбиту.':'Изучаем Землю с орбиты и передаём данные на наземную станцию.')+'</p></details></main></html>';
  if(modifier)html=html.replace('#10121ce8,#10121c30','#fffffffa,#ffffff66').replace('color:white;font','color:#0B3558;font').replace('#F2A51A','#0877B3').replace('#10121ccc','#ffffffdd').replace('background:white;color:#161620','background:#0877B3;color:white');
  site.srcdoc=html;
  if(url)URL.revokeObjectURL(url);url=URL.createObjectURL(new Blob([html],{type:'text/html;charset=utf-8'}));
  const link=document.createElement('a');link.href=url;link.target='_blank';link.rel='noopener';link.textContent='Открыть сайт';actions.append(link);act('Скачать HTML',()=>download(new Blob([html],{type:'text/html;charset=utf-8'}),'mission.html'),true)
 }
 function exportGame(){
  // User-provided titles only appear as escaped text in the portable page.
  const safe=theme.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  function setup(){
   const button=document.querySelector('button'),output=document.querySelector('output'),goal=Number(button.dataset.goal);
   let count=0,start=0;
   button.onclick=()=>{
    if(count===goal){count=0;button.textContent='✦';output.textContent='Поймай '+goal+' звёзд';return}
    if(!count)start=performance.now();
    count++;
    button.style.left=(16+Math.random()*68)+'%';button.style.top=(25+Math.random()*55)+'%';output.textContent=count+' / '+goal;
    if(count===goal){
     output.textContent='Время — '+((performance.now()-start)/1000).toFixed(2).replace('.',',')+' с';
     button.style.left=button.style.top='50%';button.textContent='↻'
    }
   }
  }
  const html='<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+safe+'</title><style>body{background:radial-gradient(#0b3558,#07131f);height:100dvh;overflow:hidden;padding:0 4vw;margin:0;font:600 18px system-ui;color:white;display:flex;align-items:start;justify-content:space-between;gap:10px}h1,output{margin:4vh 0;font-size:clamp(17px,2.5vw,32px);overflow-wrap:anywhere}output{color:#F2A51A;text-align:right}button{position:absolute;left:50%;top:50%;translate:-50% -50%;color:#F2A51A;background:#f2a51a15;border-radius:50%;border:1px solid #f2a51a66;width:72px;height:72px;font-size:44px;cursor:pointer;touch-action:manipulation;box-shadow:0 0 30px #F2A51A33}</style><h1>'+safe+'</h1><output>Поймай '+goal+' звёзд</output><button aria-label="Поймать звезду или начать заново" data-goal="'+goal+'">✦</button><script>('+setup.toString()+')()<'+ '/script></html>';
  download(new Blob([html],{type:'text/html;charset=utf-8'}),'stars.html')
 }
 function moveTarget(){target.style.left=(14+Math.random()*72)+'%';target.style.top=(27+Math.random()*47)+'%'}
 target.onclick=()=>{
  if(!score)startAt=performance.now();score++;moveTarget();
  if(score===goal){endTime=((performance.now()-startAt)/1000).toFixed(2).replace('.',',');target.hidden=true;guide.textContent='';act('Ещё раз',render);act('Скачать игру в HTML',exportGame,true)}draw()
 };
 function wheelDiameter(){
  const fromCAD=document.getElementById('demo-cad')?.getDraft?.();
  const n=Number(fromCAD?.[0]===0?fromCAD[1]:window.asaWheel);
  return Number.isFinite(n)&&n>=45&&n<=90?n:65
 }
 function wheelTip(){
  const d=wheelDiameter(),compare=d===84?65:84,cm=x=>(Math.PI*x/10).toFixed(1).replace('.',',');
  help={source:'wheel',prompt:'Как изменится движение робота TT, если заменить колёса Ø '+d+' мм на Ø '+compare+' мм при тех же оборотах мотора?',
   answer:'За один оборот колесо проходит путь, равный длине окружности. Для Ø '+d+' мм это '+cm(d)+' см, для Ø '+compare+' мм — '+cm(compare)+' см. При одинаковых оборотах без проскальзывания скорость '+(compare>d?'вырастет':'снизится')+' на '+Math.round(Math.abs(compare/d-1)*100)+'%.\n\nИспытай оба диаметра на одной трассе. Сравни время, оставив маршрут и препятствия на месте.'};
  render()
 }
 tips.forEach(b=>b.onclick=wheelTip);
 function render(){
  if(preset===2&&mode!==0)preset=0;
  const diameter=wheelDiameter();
  tips.forEach(b=>b.textContent='Что даёт Ø '+diameter+' мм?');
  badge.hidden=[3,4,5,6].includes(mode);format.selectedIndex=mode;
  if(topic.options)topic.options[0].hidden=mode!==0;
  topic.value=String(preset);
  if(picks[2])picks[2].hidden=mode!==0;
  if(active&&!help&&(mode===0||mode===5)){
    const img=art[preset];
    if(!img.src&&img.dataset.src){img.loading='eager';img.src=img.dataset.src}
  }
  clearInterval(codeTimer);if(url){URL.revokeObjectURL(url);url=''}
  session++;stopRec();cancelAnimationFrame(frame);frame=0;running=true;phase=t=0;angle=-.43;tilt=.32;drag=null;hoverAnchor=null;
  theme=customTitle(drafts.get(index()))||presets[preset];rocket=preset===0;
  picks.forEach((b,i)=>b.setAttribute('aria-pressed',String(i===preset)));
  styleEditor();
  actions.replaceChildren();guide.textContent='';target.hidden=mode!==6;text.hidden=mode!==3;site.hidden=mode!==5;program.hidden=mode!==4;main.hidden=mode===3||mode===4||mode===5;main.style.touchAction=mode===2?'pan-y pinch-zoom':'auto';main.style.cursor=mode===2?'grab':'auto';main.tabIndex=mode===2?0:-1;
  compose.hidden=Boolean(help);reply.hidden=!help;
  const wheel=help?.source==='wheel',title=wheel?'Подбор колёс':'Разбор схемы';
  root.dataset.title=help?title:tabs[mode].textContent+' · '+theme;
  const code=wheel?'wheel':String(!!help);
  if(root.dataset.guidance!==code){
   root.dataset.guidance=code;root.dispatchEvent(new Event('ai-change'))
  }
  if(help){
   q('.asm-question').textContent=help.prompt;q('.asm-answer').textContent=help.answer;
   q('.asm-reply strong').textContent=title;
   q('.asm-back button').textContent=wheel?'Изменить в CAD':'Вернуться к схеме';
   q('.asm-mini').hidden=true; q('.asm-tabs').hidden=true;
   q('.asm-app').dataset.reply='true'
  }else{
   q('.asm-mini').hidden=false;q('.asm-tabs').hidden=false;
   q('.asm-app').dataset.reply='false'
  }
  main.setAttribute('aria-label',tabs[mode].textContent+' — '+theme);
  tabs.forEach((b,i)=>b.setAttribute('aria-pressed',String(i===mode&&!help)));
  if(!active||help)return;
  ready=true;
  if(mode===0)act('Скачать изображение',()=>{
   const img=art[preset];if(!img.naturalWidth){status.textContent='Изображение ещё загружается';return}
   const out=document.createElement('canvas');out.width=img.naturalWidth;out.height=img.naturalHeight;const ctx=out.getContext('2d');
   if(modifier===2)ctx.filter='grayscale(100%)';if(modifier===1)ctx.filter='saturate(135%) contrast(118%)';
   ctx.drawImage(img,0,0);ctx.filter='none';
   if(modifier===1){
    const grad=ctx.createLinearGradient(0,out.height*.44,0,out.height);grad.addColorStop(0,'#071d3500');grad.addColorStop(1,'#071d35ed');
    ctx.fillStyle=grad;ctx.fillRect(0,out.height*.44,out.width,out.height*.56);ctx.fillStyle='#fff';ctx.font=cssFont(74);ctx.fillText(theme,50,out.height-50,out.width-100)
   }
   out.toBlob(b=>download(b,['rocket.png','satellite.png','robot-tt.png'][preset]),'image/png')
  },true);
  if(mode===1||mode===2)model();
  if(mode===1){
   running=!matchMedia('(prefers-reduced-motion:reduce)').matches;
   act(running?'Пауза':'Смотреть',b=>{running=!running;b.textContent=running?'Пауза':'Смотреть';phase=0;if(running&&!frame)frame=requestAnimationFrame(animate)});
   if(window.MediaRecorder&&main.captureStream)act('Скачать '+seconds+' с',rec);if(running)frame=requestAnimationFrame(animate)
  }
  if(mode===2){
   guide.textContent='Потяни, чтобы повернуть модель';
   act('Скачать OBJ',()=>download(new Blob([mesh.map(v=>'v '+v.join(' ')).concat(faces.map(([v])=>'f '+v.map(i=>i+1).join(' '))).join('\n')],{type:'text/plain'}),'model.obj'),true)
  }
  if(mode===3)article();if(mode===4)coding();if(mode===5)webpage();
  if(mode===6){score=0;target.style.left='50%';target.style.top='50%';guide.textContent='Поймай '+goal+' звёзд на время'}
  resize();
  if(view.animate&&!matchMedia('(prefers-reduced-motion:reduce)').matches)view.animate([{opacity:.55},{opacity:1}],{duration:250})
 }
 function scheduledDraw(){
  if(!repaint&&visible&&active)repaint=requestAnimationFrame(()=>{
   repaint=0;if(visible&&active&&mode===2&&!help)draw()
  })
 }
 main.onpointerdown=e=>{if(mode===2){main.setPointerCapture(e.pointerId);drag=[e.clientX,e.clientY,angle,tilt]}};
 let hoverAnchor=null;
 main.onpointermove=e=>{
  if(mode!==2)return;
  if(drag){angle=drag[2]+(e.clientX-drag[0])*.012;tilt=drag[3]+(e.clientY-drag[1])*.012;scheduledDraw()}
  else if(e.pointerType==='mouse'&&!matchMedia('(prefers-reduced-motion:reduce)').matches){
   if(!hoverAnchor)hoverAnchor=[e.clientX,e.clientY,angle,tilt];
   angle=hoverAnchor[2]+(e.clientX-hoverAnchor[0])/W*.92;tilt=hoverAnchor[3]+(e.clientY-hoverAnchor[1])/H*.75;scheduledDraw()
  }
 };
 main.onpointerleave=()=>hoverAnchor=null;
 main.onlostpointercapture=()=>{drag=null;hoverAnchor=null};
 main.onkeydown=e=>{if(mode===2&&/^Arrow/.test(e.key)){e.preventDefault();angle+=e.key==='ArrowLeft'?-.18:e.key==='ArrowRight'?.18:0;tilt+=e.key==='ArrowUp'?-.18:e.key==='ArrowDown'?.18:0;draw()}};
 const copy=q('.asm-copy'),launch=q('.asm-launch');
 function copyText(open){
  const value=editor.value.trim();
  if(!value){status.textContent='Напиши запрос или верни пример.';editor.focus();return false}
  const success=()=>{if(editor.value.trim()!==value)return;status.textContent=open?'Запрос скопирован. Вставь его в открытый чат ASA Lab.':'Запрос скопирован.'};
  const fallback=()=>{
   if(editor.value.trim()!==value)return false;editor.focus({preventScroll:true});editor.select();
   try{if(document.execCommand('copy')){success();return true}}catch{}
   status.textContent='Выделили запрос. Скопируй его вручную и открой чат ASA Lab.';return false
  };
  if(open||!navigator.clipboard?.writeText)return fallback();
  try{navigator.clipboard.writeText(value).then(success,fallback);return true}catch{return fallback()}
 }
 copy.onclick=()=>copyText(false);
 function transfer(prompt){
  document.dispatchEvent(new CustomEvent('asa-ai-prompt',{detail:{prompt}}))
 }
 launch.onclick=e=>{
  const prompt=editor.value.trim();
  if(!prompt){e.preventDefault();editor.focus();status.textContent='Напиши свой запрос или верни пример.';return}
  copyText(false);transfer(prompt)
 };
 continueLink.onclick=()=>{
  const prompt=help?.prompt;if(!prompt)return;
  const selected=q('.asm-question');
  const fallback=()=>{
   const range=document.createRange(),sel=window.getSelection();
   range.selectNodeContents(selected);sel.removeAllRanges();sel.addRange(range);
   try{if(document.execCommand('copy'))sel.removeAllRanges()}catch{}
  };
  try{if(navigator.clipboard?.writeText)navigator.clipboard.writeText(prompt).catch(fallback);else fallback()}catch{fallback()}
  transfer(prompt)
 };
 picks.forEach((b,i)=>b.onclick=()=>{if(i===preset)return;preset=i;render()});
 topic.onchange=()=>{preset=Number(topic.value);render()};
 tabs.forEach((b,i)=>b.onclick=()=>{help=null;mode=i;render()});
 format.onchange=()=>{mode=format.selectedIndex;help=null;render()};
 q('.asm-back button').onclick=()=>{
  if(help?.source==='wheel'){
    window.asaGo('cad',{object:'wheel',diameter:wheelDiameter()})
  }else document.dispatchEvent(new CustomEvent('open-lab',{detail:'electro'}))
 };
 q('.asm-back button:last-child').onclick=()=>{help=null;render()};
 root.addEventListener('ask-asa',e=>{
  if(typeof e.detail?.prompt!=='string'||typeof e.detail?.answer!=='string')return;
  help={prompt:e.detail.prompt.slice(0,2100),answer:e.detail.answer.slice(0,2100)};render();
 });
 root.getDraft=()=>[mode,preset,styles.join(''),help?.prompt||'',help?.answer||'',...Array.from({length:15},(_,i)=>drafts.has(i)?'!'+drafts.get(i):''),help?.source==='wheel'?'wheel':''];
 root.setDraft=values=>{
  if(!Array.isArray(values)||![2,19,21].includes(values.length)||!Number.isInteger(values[0])||values[0]<0||values[0]>=tabs.length||![0,1,2].includes(values[1])||values[1]===2&&values[0]!==0)throw Error('Некорректный формат ИИ');
  const count=values.length===21?15:14;
  if(values.length>2&&(!values.slice(2).every(x=>typeof x==='string'&&x.length<=2100)||values[2].length!==count||!/^[012]+$/.test(values[2])||[...values[2]].some((x,i)=>+x>=options[i===14?0:Math.floor(i/2)].length-1)||values.slice(5,5+count).some(x=>x.length>1201||(x&&!x.startsWith('!')))||values.length===21&&!['','wheel'].includes(values[20])))throw Error('Повреждён черновик ИИ');
  mode=values.length===2&&values[0]>=4?values[0]+1:values[0];if(mode>=tabs.length)mode=0;
  preset=values[1];styles=values[2]?[...values[2].padEnd(15,'0')].map(Number):Array(15).fill(0);
  help=values[3]&&values[4]?{prompt:values[3],answer:values[4],source:values[20]}:null;
  drafts.clear();values.slice(5,5+count).forEach((s,i)=>{if(s)drafts.set(i,s.slice(1))});render();
 };
 art.forEach(img=>img.onload=()=>{if(active&&art[preset]===img){if(mode===5){actions.replaceChildren();webpage()}if(mode===0)draw()}});
 const show=()=>{if(active)return;active=true;render()};
 function pauseOrResume(){
   if(!visible||document.hidden){
     if(!recording){cancelAnimationFrame(frame);frame=0;phase=0}
     if(repaint){cancelAnimationFrame(repaint);repaint=0}
   }else if(active&&mode===1&&running&&!frame&&!help)frame=requestAnimationFrame(animate)
 }
 if('IntersectionObserver' in window)new IntersectionObserver(([entry])=>{
   visible=entry.isIntersecting;pauseOrResume()
 }).observe(root);
 document.addEventListener('visibilitychange',pauseOrResume);
 root.addEventListener('demo-show',show);
 root.addEventListener('demo-hide',()=>{help=null;clearInterval(codeTimer);session++;active=false;ready=false;cancelAnimationFrame(frame);frame=0;stopRec()});
 new ResizeObserver(()=>{if(active)resize()}).observe(view);
 if(!root.hidden&&root.clientWidth)show()
})();

};
