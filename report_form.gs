/**
 * Этап 7: отчёт водителя через WebApp (Mini App) в Telegram — для ВСЕХ подключённых водителей.
 * Кнопка «Создать отчёт» (Reply-клавиатура) приходит водителю при подключении (✅) и на /start;
 * отправку формы принимает только подключённый водитель (по Telegram ID из формы).
 * С 26.11.2026 тест у водителя 444604645 (Буров Степан) сочтён успешным, ограничение снято.
 *
 * Что здесь:
 *   doGet()                — отдаёт форму report_form_layout.html (тот же URL …/exec, что и у «маршрут завершён»).
 *                            Форма — шаблон: в неё подставляется webAppUrl — POST принимается ТОЛЬКО по
 *                            адресу …/exec, а location.href после редиректа Apps Script указывает на
 *                            script.googleusercontent.com — тот на POST отвечает HTML-страницей.
 *   botReportFromWeb_(q)   — принимает заполненную форму (doPost, action 'report'), собирает отчёт
 *                            и шлёт его в группу + копию водителю через sendReport_ (telegram_report.gs).
 *   botReportKeyboard_(d)  — Reply-клавиатура с кнопкой «Создать отчёт» (открывает форму).
 *
 * Кто отправил отчёт: кнопка каждого водителя открывает форму с ?d=<его Telegram ID> в адресе —
 * бот подставляет ID при отправке кнопки, doGet вшивает его в форму, форма возвращает вместе с данными.
 * Telegram initDataUnsafe НЕ используется: страница Apps Script живёт в песочной iframe-обёртке Google,
 * telegram-web-app.js в ней не инициализируется, initDataUnsafe пустой (из-за этого первые отчёты шли
 * «Без имени»). Защита — как у самой кнопки: кто видит кнопку в своём чате с ботом, тот и водитель.
 *   botGiveReportButton()  — вручную: прислать кнопку и объявление ВСЕМ подключённым водителям.
 *
 * Порядок установки:
 *   1) Файл HTML: КОНСОЛЬ СКРИПТОВ → + → HTML. Название — report_form_layout (НЕ report_form: HTML-файлу
 *      нельзя давать имя, совпадающее с файлом скрипта report_form.gs). Скопировать туда содержимое
 *      report_form_layout.html из репозитория (в репозитории файл называется так же, как в Apps Script).
 *   2) Управление развертываниями → ✎ → Версия «Новая» (без этого работает старый код без формы).
 *   3) botGiveReportButton() — прислать кнопку и объявление всем подключённым водителям.
 * Примечание: Telegram ID из формы (initDataUnsafe) не проверяется подписью — его можно подделать
 *   из консоли браузера, зная адрес …/exec. Защита от посторонних — только сама кнопка в чате с ботом.
 */

const REPORT_TYPES = ['Розница', 'ОПТ', 'Розница и ОПТ'];
const REPORT_STATUS = ['Сдан', 'Не сдан', 'Не загружен'];
const REPORT_CUR = ['BYN', 'USD', 'EUR', 'RUB'];

/** Форма отчёта: Telegram открывает её по кнопке web_app. HTML-файл назван иначе,
 *  потому что Apps Script не даёт HTML-файлу имя, совпадающее с файлом скрипта (report_form.gs).
 *  Форма — шаблон: в неё подставляются webAppUrl (POST принимается ТОЛЬКО по адресу …/exec — location.href
 *  после редиректа Apps Script указывает на script.googleusercontent.com, тот на POST отвечает HTML-страницей)
 *  и uid водителя из параметра ?d= адреса кнопки. */
function doGet(e) {
  const t = HtmlService.createTemplateFromFile('report_form_layout');
  t.webAppUrl = ScriptApp.getService().getUrl();  // адрес …/exec текущего развёртывания
  const d = e && e.parameter ? String(e.parameter.d || '') : '';
  t.uid = /^\d+$/.test(d) ? d : '';  // Telegram ID водителя, чья кнопка открыла форму
  return t.evaluate()
    .setTitle('Отчёт по маршруту')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** Reply-клавиатура с кнопкой «Создать отчёт» для водителя driver.
 *  Кнопка открывает форму с ?d=<Telegram ID> — по нему форма узнаёт, кто отправляет отчёт.
 *  Без driver — без параметра (тогда форма примет отчёт только с непустым uid, см. botReportFromWeb_). */
function botReportKeyboard_(driver) {
  const url = String(PropertiesService.getScriptProperties().getProperty(BOT_P.webApp) || '').trim();
  if (!url) {
    throw new Error('Не задано свойство скрипта BOT_WEBAPP_URL — разверните веб-приложение (см. driver_bot.gs) ' +
      'и впишите адрес …/exec.');
  }
  const u = driver && /^\d+$/.test(String(driver.id)) ? url + '?d=' + driver.id : url;
  return { keyboard: [[{ text: 'Создать отчёт', web_app: { url: u } }]], resize_keyboard: true };
}

/** Вручную: прислать кнопку «Создать отчёт» и объявление ВСЕМ подключённым водителям. */
function botGiveReportButton() {
  const drivers = botDrivers_(botBook_()).filter(d => d.status === BOT_ST.active);
  if (!drivers.length) throw new Error('Подключённых водителей нет.');
  drivers.forEach(d => {
    try {
      botSend_(d.id, 'Теперь через этот чат можно создать новый отчёт.', botReportKeyboard_(d));
      console.log('Отправлено: ' + botFullName_(d) + ' (' + d.id + ')');
    } catch (e) {
      console.error('Не отправлено, ' + botFullName_(d) + ' (' + d.id + '): ' + (e.stack || e.message));
    }
  });
}

/**
 * Отчёт из формы (doPost, action 'report'). Проверяет, собирает данные как для buildMessage_
 * и шлёт в группу + копию водителю через sendReport_. Возвращает { ok, driver } или { ok: false, error }.
 */
function botReportFromWeb_(q, step) {
  step = step || function () {};
  step('водитель');
  const uid = String(q.uid || '').trim();
  const ss = botBook_();
  const drivers = botDrivers_(ss);
  // Кто отправил: Telegram ID из адреса кнопки (?d=). Пустой — форму открыли не кнопкой
  // (например, в браузере по адресу …/exec): отчёт без имени не принимаем.
  if (!uid) {
    return { ok: false, error: 'Откройте форму кнопкой «Создать отчёт» в чате с ботом — тогда отчёт будет с вашим именем.' };
  }
  const driver = drivers.find(d => d.id === uid);
  if (!driver || driver.status !== BOT_ST.active) {
    return { ok: false, error: 'Вы не подключены к боту — напишите ему /start.' };
  }

  // --- Тип
  const type = String(q.type || 'Розница');
  if (REPORT_TYPES.indexOf(type) < 0) return { ok: false, error: 'Неизвестный тип рейса: ' + type };
  const withRoute = type !== 'ОПТ';      // маршрут и км — не у ОПТ
  const withPoints = type !== 'ОПТ';
  const withDelivery = type === 'ОПТ';   // дата доставки — только у ОПТ
  const withRetailCash = type !== 'ОПТ'; // касса розница — у розницы (и у «розница и ОПТ»)
  const withOptCash = type !== 'Розница'; // касса ОПТ — у ОПТ (и у «розница и ОПТ»), в отчёт — строкой в комментарий

  // --- Дата доставки (только ОПТ): из формы yyyy-mm-dd → в отчёт дд.мм.гггг
  let deliveryDate = '';
  if (withDelivery) {
    const m = String(q.deliveryDate || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m || Number(m[2]) < 1 || Number(m[2]) > 12 || Number(m[3]) < 1 || Number(m[3]) > 31) {
      return { ok: false, error: 'Укажите дату доставки.' };
    }
    deliveryDate = m[3] + '.' + m[2] + '.' + m[1];
  }

  // --- Номер маршрута и километраж
  step('маршрут');
  let route = '';
  let km = '';
  if (withRoute) {
    route = String(q.route || '').trim();
    if (!/^\d+$/.test(route)) return { ok: false, error: 'Номер маршрута — целое число больше нуля.' };
    const tracker = q.tracker === true || q.tracker === 'true';
    km = tracker ? '' : String(q.km || '').trim();
    if (!tracker && !/^\d+$/.test(km)) {
      return { ok: false, error: 'Километраж — целое число, либо поставьте галочку «По трекеру».' };
    }
  }

  // --- Точки
  step('точки');
  const points = [];
  if (withPoints) {
    const list = Array.isArray(q.points) ? q.points : [];
    if (!list.length) return { ok: false, error: 'Добавьте хотя бы одну точку.' };
    for (let i = 0; i < list.length; i++) {
      const st = String(list[i].status || '');
      if (REPORT_STATUS.indexOf(st) < 0) return { ok: false, error: 'Точка ' + (i + 1) + ': неизвестный статус.' };
      points.push({ label: String(i + 1), value: st, comment: String(list[i].comment || '').trim() });
    }
  }

  // --- Кассы
  step('касса');
  const money = {};   // касса розница → валюты отчёта
  const optCash = []; // касса ОПТ → строкой в комментарий
  const cashCheck = list => {
    if (list.length > REPORT_CUR.length) return 'В кассе не больше ' + REPORT_CUR.length + ' валют.';
    for (let i = 0; i < list.length; i++) {
      const cur = String(list[i].cur || '').toUpperCase();
      const amount = String(list[i].amount || '').trim();
      if (REPORT_CUR.indexOf(cur) < 0) return 'Неизвестная валюта: ' + cur;
      if (list.some((x, j) => j !== i && String(x.cur || '').toUpperCase() === cur)) {
        return 'Валюта ' + cur + ' указана дважды.';
      }
      if (!/^\d+([.]\d+)?$/.test(amount)) {
        return 'Сумма для ' + cur + ' — число, например 1500 или 120.50.';
      }
    }
    return '';
  };
  if (withRetailCash) {
    const list = Array.isArray(q.cash) ? q.cash : [];
    const err = cashCheck(list);
    if (err) return { ok: false, error: err };
    list.forEach(c => { money[String(c.cur).toUpperCase()] = String(c.amount).trim(); });
  }
  if (withOptCash) {
    const list = Array.isArray(q.optCash) ? q.optCash : [];
    const err = cashCheck(list);
    if (err) return { ok: false, error: 'Касса ОПТ: ' + err };
    list.forEach(c => optCash.push({ cur: String(c.cur).toUpperCase(), amount: String(c.amount).trim() }));
  }

  // --- Комментарий: касса ОПТ, комментарии к точкам, общий комментарий
  const commentParts = [];
  if (optCash.length) {
    commentParts.push('Касса ОПТ: ' + optCash.map(c => c.cur + ' ' + c.amount).join(', '));
  }
  points.forEach(p => { if (p.comment) commentParts.push('Точка ' + p.label + ': ' + p.comment); });
  const general = String(q.comment || '').trim();
  if (general) commentParts.push(general);
  const comment = commentParts.join('\n');

  // --- ФИО водителя (driver найден выше по uid из адреса кнопки)
  step('имя');
  const name = botFullName_(driver);

  step('отправка');
  sendReport_({
    name: name,
    type: type,
    routeRaw: route,
    km: km,
    deliveryDate: deliveryDate,
    points: points,
    byn: money.BYN || '', usd: money.USD || '', eur: money.EUR || '', rub: money.RUB || '',
    comment: comment,
    timestamp: new Date(),
  });
  return { ok: true, driver: name };
}
