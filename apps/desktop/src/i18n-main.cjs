// Words the desktop shell itself shows (tray menu, notifications). The page tells us the language through SherzNativeHost.setLanguage().
const T = {
  open:     { en: 'Open SHERZ', uz: 'SHERZ ni ochish', ru: 'Открыть SHERZ' },
  hotkey:   { en: 'Hotkey: {0}', uz: 'Tezkor tugma: {0}', ru: 'Горячая клавиша: {0}' },
  tray:     { en: 'Keep running in the tray when closed', uz: 'Yopilganda tray da ishlashda qolsin', ru: 'Работать в трее после закрытия' },
  login:    { en: 'Start with the computer', uz: 'Kompyuter bilan birga ishga tushsin', ru: 'Запускать вместе с компьютером' },
  quit:     { en: 'Quit SHERZ', uz: 'SHERZ dan chiqish', ru: 'Выйти из SHERZ' },
  saved:    { en: 'Saved to Downloads', uz: 'Yuklamalar papkasiga saqlandi', ru: 'Сохранено в «Загрузки»' },
  upd:      { en: 'Check for updates', uz: 'Yangilanishni tekshirish', ru: 'Проверить обновления' },
  updReady: { en: 'SHERZ {0} is ready', uz: 'SHERZ {0} tayyor', ru: 'SHERZ {0} готов' },
  updText:  { en: 'The new version is downloaded. Restart to finish updating.', uz: 'Yangi versiya yuklab olindi. Yangilashni tugatish uchun qayta ishga tushiring.', ru: 'Новая версия загружена. Перезапустите, чтобы завершить обновление.' },
  updNow:   { en: 'Restart now', uz: 'Hozir qayta ishga tushirish', ru: 'Перезапустить сейчас' },
  updLater: { en: 'Later', uz: 'Keyinroq', ru: 'Позже' },
  updNone:  { en: 'You have the latest version ({0}).', uz: 'Sizda eng so‘nggi versiya ({0}).', ru: 'У вас последняя версия ({0}).' },
  updFail:  { en: 'Could not check for updates right now.', uz: 'Hozir yangilanishni tekshirib bo‘lmadi.', ru: 'Сейчас не удалось проверить обновления.' },
  hOff:     { en: 'Let SHERZ use a folder…', uz: 'SHERZ ga papka ochish…', ru: 'Открыть SHERZ доступ к папке…' },
  hOn:      { en: 'Folder: {0} · connected', uz: 'Papka: {0} · ulangan', ru: 'Папка: {0} · подключена' },
  hWait:    { en: 'Folder: {0} · connecting…', uz: 'Papka: {0} · ulanmoqda…', ru: 'Папка: {0} · подключение…' },
  hPaused:  { en: 'Folder: {0} · paused', uz: 'Papka: {0} · to‘xtatilgan', ru: 'Папка: {0} · на паузе' },
  hPause:   { en: 'Pause file access', uz: 'Fayllarga kirishni to‘xtatib turish', ru: 'Приостановить доступ к файлам' },
  hFolder:  { en: 'Open the folder', uz: 'Papkani ochish', ru: 'Открыть папку' },
  hLog:     { en: 'Show file activity', uz: 'Fayl amallarini ko‘rish', ru: 'Показать действия с файлами' },
  hStop:    { en: 'Disconnect the folder', uz: 'Papkani uzish', ru: 'Отключить папку' },
  hPick:    { en: 'Choose the one folder SHERZ may use', uz: 'SHERZ ishlatadigan bitta papkani tanlang', ru: 'Выберите одну папку для SHERZ' },
  hUse:     { en: 'Use this folder', uz: 'Shu papkani tanlash', ru: 'Выбрать эту папку' },
  tip:      { en: 'SHERZ', uz: 'SHERZ', ru: 'SHERZ' },
};
function pick(lang) { const l = String(lang || '').toLowerCase().slice(0, 2); return l === 'uz' || l === 'ru' ? l : 'en'; }
function t(key, lang, ...vars) { const e = T[key]; const s = (e && (e[pick(lang)] || e.en)) || key; return s.replace(/\{(\d)\}/g, (_, i) => (vars[+i] == null ? '' : String(vars[+i]))); }
module.exports = { t, pick };
