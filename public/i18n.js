/* public/i18n.js — Uzbek / English / Russian for the whole web app, no framework.
 *
 * How it works
 *  - Language = the user's choice (localStorage "sherz_lang": auto | uz | en | ru) or, on "auto", the device language
 *    (navigator.languages → first of uz / ru / en; anything else → en).
 *  - Every UI string lives ONCE in DICT as [en, uz, ru]. A string found anywhere in the page (in ANY of the three languages, the app grew
 *    up mixed) is swapped for the chosen language: text nodes, placeholder / title / aria-label / alt, and text that scripts add later
 *    (a MutationObserver watches the page). Entries may contain {0} {1} slots for numbers / names.
 *  - Chat messages, project names, file names and anything the user or the AI wrote are NOT touched (see skip()).
 *  - Scripts can call SherzI18n.t('Teach a skill') or SherzI18n.t('Show all ({0})', [31]); SherzI18n.lang is sent with every chat request.
 *  - Longer sentences with inline markup use data-i18n-html="<key>" and HTMLD below (static, trusted text only).
 */
(function () {
  'use strict';
  const SUP = ['uz', 'en', 'ru'], KEY = 'sherz_lang', IDX = { en: 0, uz: 1, ru: 2 };

  /* ───────────── dictionary: [English, O‘zbek, Русский] ───────────── */
  const D = [
    // runtime messages (these used to be hard-coded Uzbek in index.html)
    ['Error', 'Xato', 'Ошибка'],
    ['Could not play the voice reply.', 'Ovozli javobni ijro etib bo`lmadi.', 'Не удалось воспроизвести голосовой ответ.'],
    ['Voice playback failed: {0}', 'Ovozni ijro etishda xatolik: {0}', 'Ошибка воспроизведения голоса: {0}'],
    ['SHERZ took too long to answer. Please try again.', 'SHERZ javob berishga ulgurmadi. Qayta urinib ko`ring.', 'SHERZ не успел ответить. Попробуйте ещё раз.'],
    ['Network error: {0}', 'Tarmoq xatosi: {0}', 'Ошибка сети: {0}'],
    ['Could not load.', 'Yuklab bo`lmadi.', 'Не удалось загрузить.'],
    ['Could not stop recording: {0}', 'Yozishni to`xtatib bo`lmadi: {0}', 'Не удалось остановить запись: {0}'],
    ['Could not start the microphone: {0}', 'Mikrofonni ishga tushirib bo`lmadi: {0}', 'Не удалось включить микрофон: {0}'],
    // — teaching the wake word —
    ['Teach SHERZ your voice', 'SHERZ’ga ovozingizni o‘rgating', 'Научите SHERZ узнавать ваш голос'],
    ['Forget how I say it', 'Aytishimni unutish', 'Забыть, как я это говорю'],
    ['Teach SHERZ your voice first. Until then it can’t hear “SHERZ” in this app.', 'Avval SHERZ’ga ovozingizni o‘rgating. Ungacha u bu ilovada “SHERZ”ni eshita olmaydi.', 'Сначала научите SHERZ узнавать ваш голос. До этого он не слышит «SHERZ» в этом приложении.'],
    ['SHERZ will learn how you say its name, so it can wake up when you call it. You say “SHERZ” 12 times, then read a few lines aloud. It takes about 2 minutes. Your recordings stay on this device and are deleted right after.', 'SHERZ ismini qanday aytishingizni o‘rganadi va chaqirganingizda uyg‘onadi. Siz 12 marta “SHERZ” deysiz, keyin bir necha qatorni ovoz chiqarib o‘qiysiz. Bu taxminan 2 daqiqa oladi. Yozuvlar shu qurilmada qoladi va darhol o‘chiriladi.', 'SHERZ запомнит, как вы произносите его имя, и будет просыпаться на ваш зов. Вы скажете «SHERZ» 12 раз, затем прочитаете вслух несколько строк. Это займёт около 2 минут. Записи остаются на этом устройстве и сразу удаляются.'],
    ['Start', 'Boshlash', 'Начать'],
    ['Not now', 'Hozir emas', 'Не сейчас'],
    ['Finish', 'Tugatish', 'Завершить'],
    ['Record again', 'Qayta yozish', 'Записать снова'],
    ['Opening the microphone…', 'Mikrofon ochilmoqda…', 'Включаю микрофон…'],
    ['Say “SHERZ”', '“SHERZ” deng', 'Скажите «SHERZ»'],
    ['Say it 12 times with a short pause after each. Change it a little: louder, quieter, faster, from farther away.', '12 marta ayting, har biridan keyin biroz to‘xtang. Ozgina o‘zgartirib turing: balandroq, pastroq, tezroq, uzoqroqdan.', 'Повторите 12 раз с короткой паузой. Немного меняйте: громче, тише, быстрее, издалека.'],
    ['Only “SHERZ”, please: one short word.', 'Faqat “SHERZ” deng: bitta qisqa so‘z.', 'Только «SHERZ», пожалуйста: одно короткое слово.'],
    ['I didn’t catch that. Say “SHERZ” once more.', 'Eshitolmadim. Yana bir marta “SHERZ” deng.', 'Не расслышал. Скажите «SHERZ» ещё раз.'],
    ['Good. {0} left.', 'Yaxshi. Yana {0} ta qoldi.', 'Хорошо. Осталось: {0}.'],
    ['Now read this aloud', 'Endi buni ovoz chiqarib o‘qing', 'Теперь прочитайте это вслух'],
    ['This teaches SHERZ what is not its name. Read in your normal voice until the bar is full.', 'Bu SHERZ’ga nima uning ismi emasligini o‘rgatadi. Chiziq to‘lguncha oddiy ovozda o‘qing.', 'Так SHERZ узнает, что не является его именем. Читайте обычным голосом, пока полоса не заполнится.'],
    ['Learning your voice…', 'Ovozingizni o‘rganyapman…', 'Запоминаю ваш голос…'],
    ['This takes up to a minute. Keep this window open.', 'Bu bir daqiqagacha vaqt oladi. Oynani yopmang.', 'Это займёт до минуты. Не закрывайте окно.'],
    ['That didn’t work well enough', 'Yetarlicha yaxshi chiqmadi', 'Получилось недостаточно хорошо'],
    ['Please record again in a quiet place, a little closer to the microphone.', 'Iltimos, tinch joyda, mikrofonga biroz yaqinroq turib qayta yozing.', 'Запишите ещё раз в тихом месте, чуть ближе к микрофону.'],
    ['Try it: say “SHERZ”', 'Sinab ko‘ring: “SHERZ” deng', 'Проверьте: скажите «SHERZ»'],
    ['Every time SHERZ hears its name, the counter goes up. If it misses often, record again.', 'SHERZ ismini eshitgan sari hisob oshadi. Ko‘p o‘tkazib yuborsa, qayta yozing.', 'Каждый раз, когда SHERZ слышит своё имя, счётчик растёт. Если часто пропускает, запишите снова.'],
    ['Heard: {0}', 'Eshitildi: {0}', 'Услышал: {0}'],
    ['The wake word detector could not start. Restart SHERZ.', 'Chaqiruv so‘zi detektori ishga tushmadi. SHERZ’ni qayta oching.', 'Не удалось запустить распознавание имени. Перезапустите SHERZ.'],
    // — mouse and keyboard —
    ['Using the mouse and keyboard is switched off in the SHERZ tray menu.', 'Sichqoncha va klaviaturani ishlatish SHERZ trey menyusida o‘chirilgan.', 'Мышь и клавиатура выключены в меню SHERZ в трее.'],
    ['SHERZ is already working in a window.', 'SHERZ allaqachon bir oynada ishlayapti.', 'SHERZ уже работает в одном окне.'],
    ['That window looks private, so SHERZ does not work in it.', 'Bu oyna maxfiy ko‘rinadi, shuning uchun SHERZ unda ishlamaydi.', 'Это окно похоже на личное, поэтому SHERZ в нём не работает.'],
    ['SHERZ does not work in command lines and system tools.', 'SHERZ buyruq satri va tizim vositalarida ishlamaydi.', 'SHERZ не работает в командной строке и системных инструментах.'],
    ['SHERZ does not work in its own window.', 'SHERZ o‘zining oynasida ishlamaydi.', 'SHERZ не работает в собственном окне.'],
    ['The Stop key (Ctrl+Alt+S) is used by another program, so SHERZ did not start.', 'To‘xtatish tugmasi (Ctrl+Alt+S) boshqa dasturda band, shuning uchun SHERZ boshlamadi.', 'Клавиша остановки (Ctrl+Alt+S) занята другой программой, поэтому SHERZ не начал.'],
    ['The window was closed, so SHERZ stopped.', 'Oyna yopildi, shuning uchun SHERZ to‘xtadi.', 'Окно закрыто, поэтому SHERZ остановился.'],
    ['You moved the mouse, so SHERZ stopped.', 'Sichqonchani qimirlatdingiz, shuning uchun SHERZ to‘xtadi.', 'Вы двинули мышь, поэтому SHERZ остановился.'],
    ['Stopped.', 'To‘xtatildi.', 'Остановлено.'],
    ['SHERZ stopped because this took too long.', 'Bu juda uzoq davom etgani uchun SHERZ to‘xtadi.', 'SHERZ остановился, потому что прошло слишком много времени.'],
    ['SHERZ stopped after 40 actions. Ask again to go on.', 'SHERZ 40 ta amaldan keyin to‘xtadi. Davom etish uchun yana so‘rang.', 'SHERZ остановился после 40 действий. Попросите ещё раз, чтобы продолжить.'],
    ['Something went wrong, so SHERZ stopped.', 'Xatolik yuz berdi, shuning uchun SHERZ to‘xtadi.', 'Что-то пошло не так, поэтому SHERZ остановился.'],
    ['The hourly limit for working on the computer is reached. Try again later.', 'Kompyuterda ishlash uchun soatlik limit tugadi. Keyinroq urinib ko‘ring.', 'Часовой лимит работы на компьютере исчерпан. Попробуйте позже.'],
    ['SHERZ could not decide on the next step. Try again in a moment.', 'SHERZ keyingi qadamni aniqlay olmadi. Birozdan so‘ng urinib ko‘ring.', 'SHERZ не смог определить следующий шаг. Попробуйте чуть позже.'],
    // — look at my screen —
    ['Looking at windows is switched off in the SHERZ tray menu.', 'Oynalarga qarash SHERZ trey menyusida o‘chirilgan.', 'Просмотр окон выключен в меню SHERZ в трее.'],
    ['There is no window to show. Open one and try again.', 'Ko‘rsatadigan oyna yo‘q. Birorta oynani ochib, qayta urinib ko‘ring.', 'Нет окон для показа. Откройте окно и попробуйте снова.'],
    ['That window was closed. Try again.', 'Bu oyna yopilgan. Qayta urinib ko‘ring.', 'Это окно закрыто. Попробуйте снова.'],
    ['That window looks private, so SHERZ did not look at it.', 'Bu oyna maxfiy ko‘rinadi, shuning uchun SHERZ unga qaramadi.', 'Это окно похоже на личное, поэтому SHERZ не стал на него смотреть.'],
    ['The picture could not be taken. Try again.', 'Suratga olib bo‘lmadi. Qayta urinib ko‘ring.', 'Не удалось сделать снимок. Попробуйте снова.'],
    ['SHERZ can look at a window only in the desktop app.', 'SHERZ oynaga faqat kompyuter ilovasida qaray oladi.', 'SHERZ может смотреть на окно только в приложении для компьютера.'],
    // — voice messages —
    ['Voice message: hold to record, or tap', 'Ovozli xabar: bosib turing yoki bir marta bosing', 'Голосовое сообщение: удерживайте или нажмите'],
    ['Slide to cancel', 'Bekor qilish uchun suring', 'Смахните для отмены'],
    ['Delete recording', 'Yozuvni o‘chirish', 'Удалить запись'],
    ['Play voice message', 'Ovozli xabarni eshitish', 'Прослушать голосовое сообщение'],
    ['Listening to your message…', 'Xabaringiz tinglanmoqda…', 'Слушаю ваше сообщение…'],
    ['Couldn’t send this voice message.', 'Ovozli xabar yuborilmadi.', 'Не удалось отправить голосовое сообщение.'],
    ['I couldn’t make out the words.', 'So‘zlarni tushuna olmadim.', 'Не удалось разобрать слова.'],
    ['I didn’t hear anything. Check the microphone and try again.', 'Hech narsa eshitilmadi. Mikrofonni tekshirib, qayta urinib ko‘ring.', 'Ничего не слышно. Проверьте микрофон и попробуйте снова.'],
    ['Hold to record, let go to send. Or tap once to record hands-free.', 'Yozish uchun bosib turing, yuborish uchun qo‘yib yuboring. Yoki bir marta bosib, erkin gapiring.', 'Удерживайте для записи, отпустите для отправки. Или нажмите один раз и говорите свободно.'],
    ['That is the longest a voice message can be. Send it or delete it.', 'Ovozli xabar bundan uzun bo‘la olmaydi. Uni yuboring yoki o‘chiring.', 'Это максимальная длина голосового сообщения. Отправьте или удалите его.'],
    ['Allow the microphone for SHERZ to record a voice message.', 'Ovozli xabar yozish uchun SHERZ’ga mikrofondan foydalanishga ruxsat bering.', 'Разрешите SHERZ доступ к микрофону, чтобы записать голосовое сообщение.'],
    ['No microphone was found.', 'Mikrofon topilmadi.', 'Микрофон не найден.'],
    ['Close live voice first, then record a voice message.', 'Avval jonli suhbatni yoping, keyin ovozli xabar yozing.', 'Сначала закройте живой разговор, затем запишите голосовое сообщение.'],
    ['Your voice message was not sent, because you left that chat.', 'Ovozli xabar yuborilmadi, chunki siz o‘sha suhbatdan chiqdingiz.', 'Голосовое сообщение не отправлено, потому что вы вышли из того чата.'],
    ['This recording can’t be played.', 'Bu yozuvni ijro etib bo‘lmaydi.', 'Эту запись нельзя воспроизвести.'],
    // — voice mode —
    ['Voice mode', 'Ovozli suhbat', 'Голосовой режим'],
    ['Open voice mode', 'Ovozli suhbatni ochish', 'Открыть голосовой режим'],
    ['End voice mode', 'Ovozli suhbatni tugatish', 'Завершить голосовой режим'],
    ['Minimize', 'Kichraytirish', 'Свернуть'],
    ['Mute', 'Ovozni o‘chirish', 'Выключить микрофон'],
    ['Unmute', 'Ovozni yoqish', 'Включить микрофон'],
    ['Type instead', 'Yozib yuborish', 'Написать вместо этого'],
    ['Connecting…', 'Ulanmoqda…', 'Подключение…'],
    ['Reconnecting…', 'Qayta ulanmoqda…', 'Переподключение…'],
    ['Listening…', 'Tinglayapman…', 'Слушаю…'],
    ['Thinking…', 'O‘ylayapman…', 'Думаю…'],
    ['Speaking…', 'Gapiryapman…', 'Говорю…'],
    ['Muted', 'Ovoz o‘chirilgan', 'Микрофон выключен'],
    ['Voice isn’t available right now.', 'Ovozli suhbat hozir mavjud emas.', 'Голосовой режим сейчас недоступен.'],
    ['Microphone access was denied.', 'Mikrofonga ruxsat berilmadi.', 'Доступ к микрофону запрещён.'],
    ['Your browser can’t do live voice.', 'Brauzeringiz jonli ovozni qo‘llab-quvvatlamaydi.', 'Ваш браузер не поддерживает голосовой режим.'],
    ['Voice session ended (time limit).', 'Ovozli suhbat vaqt chegarasi tufayli tugadi.', 'Голосовой сеанс завершён (лимит времени).'],
    ['Hands-free', 'Qo‘lsiz rejim', 'Без рук'],
    ['Wake word — say “SHERZ”', 'Chaqiruv so‘zi — “SHERZ” deng', 'Слово активации — скажите «SHERZ»'],
    ['Require “Hey SHERZ”', '“Hey SHERZ” talab qilinsin', 'Требовать «Hey SHERZ»'],
    ['Listening for “SHERZ”.', '“SHERZ” so‘zini kutyapman.', 'Жду слово «SHERZ».'],
    ['Listening for “Hey SHERZ”.', '“Hey SHERZ” so‘zini kutyapman.', 'Жду «Hey SHERZ».'],
    ['Allow the microphone to use the wake word.', 'Chaqiruv so‘zi uchun mikrofonga ruxsat bering.', 'Разрешите микрофон для слова активации.'],
    ['Your browser can’t listen for a wake word.', 'Brauzeringiz chaqiruv so‘zini tinglay olmaydi.', 'Ваш браузер не умеет слушать слово активации.'],
    ['Testing mode: your browser’s speech service listens for the wake word. A private on-device model replaces this before launch.', 'Sinov rejimi: chaqiruv so‘zini brauzeringizning nutq xizmati tinglaydi. Ishga tushishdan oldin uni qurilmadagi shaxsiy model almashtiradi.', 'Тестовый режим: слово активации слушает речевой сервис браузера. До запуска его заменит модель на устройстве.'],
    ['The wake word is detected on this device; audio is sent only after “SHERZ”.', 'Chaqiruv so‘zi qurilmaning o‘zida aniqlanadi; ovoz faqat “SHERZ”dan keyin yuboriladi.', 'Слово активации распознаётся на устройстве; звук отправляется только после «SHERZ».'],
    ['Say “Hey SHERZ” — or tap', '“Hey SHERZ” deng — yoki bosing', 'Скажите «Hey SHERZ» — или нажмите'],
    ['Say “SHERZ” — or tap', '“SHERZ” deng — yoki bosing', 'Скажите «SHERZ» — или нажмите'],
    ['Tap to end', 'Tugatish uchun bosing', 'Нажмите, чтобы завершить'],
    ['Type a message…', 'Xabar yozing…', 'Напишите сообщение…'],
    ['My voice', 'Mening ovozim', 'Мой голос'],
    ['Upload a clear recording (30 seconds to 2 minutes) of one person speaking. SHERZ will speak in that voice.', 'Bir kishi gapirayotgan aniq yozuvni (30 soniyadan 2 daqiqagacha) yuklang. SHERZ shu ovozda gapiradi.', 'Загрузите чёткую запись (от 30 секунд до 2 минут), на которой говорит один человек. SHERZ будет говорить этим голосом.'],
    ['Voice name', 'Ovoz nomi', 'Название голоса'],
    ['This is my own voice, or the person speaking has clearly allowed me to use it. I will not use it to deceive anyone.', 'Bu mening o‘z ovozim yoki gapirayotgan kishi undan foydalanishga aniq ruxsat bergan. Uni hech kimni aldash uchun ishlatmayman.', 'Это мой собственный голос, или говорящий явно разрешил мне его использовать. Я не буду использовать его, чтобы кого-то обманывать.'],
    ['Create my voice', 'Ovozimni yaratish', 'Создать мой голос'],
    ['Creating your voice…', 'Ovozingiz yaratilmoqda…', 'Создаём ваш голос…'],
    ['This takes up to half a minute.', 'Bu yarim daqiqagacha vaqt oladi.', 'Это займёт до полуминуты.'],
    ['SHERZ speaks in this voice', 'SHERZ shu ovozda gapiradi', 'SHERZ говорит этим голосом'],
    ['Delete my voice', 'Ovozimni o‘chirish', 'Удалить мой голос'],
    ['Delete your custom voice? It is removed from our voice provider too.', 'Ovozingiz o‘chirilsinmi? U ovoz xizmatidan ham o‘chiriladi.', 'Удалить ваш голос? Он будет удалён и у поставщика голоса.'],
    ['Your custom voice was deleted.', 'Ovozingiz o‘chirildi.', 'Ваш голос удалён.'],
    ['Your voice is ready. It is used the next time you start a voice session.', 'Ovozingiz tayyor. U keyingi ovozli suhbatda ishlatiladi.', 'Ваш голос готов. Он будет использован в следующем голосовом сеансе.'],
    ['Please confirm the permission statement first.', 'Avval ruxsat bayonotini tasdiqlang.', 'Сначала подтвердите заявление о разрешении.'],
    ['Sign in to create a custom voice.', 'Ovoz yaratish uchun hisobga kiring.', 'Войдите, чтобы создать свой голос.'],
    ['A custom voice already exists from this network. Only one is allowed per network.', 'Bu tarmoqdan allaqachon ovoz yaratilgan. Bitta tarmoqqa faqat bittasi ruxsat etiladi.', 'Из этой сети уже создан голос. Разрешён только один на сеть.'],
    ['You already have a custom voice. Delete it to make a new one.', 'Sizda allaqachon ovoz bor. Yangisini yaratish uchun uni o‘chiring.', 'У вас уже есть голос. Удалите его, чтобы создать новый.'],
    ['The recording is too short. Please use at least 30 seconds of clear speech.', 'Yozuv juda qisqa. Kamida 30 soniya aniq nutq kerak.', 'Запись слишком короткая. Нужно минимум 30 секунд чёткой речи.'],
    ['The recording is too long. Please use under 5 minutes.', 'Yozuv juda uzun. 5 daqiqadan kam bo‘lsin.', 'Запись слишком длинная. Нужно меньше 5 минут.'],
    ['The file is too big (12 MB maximum).', 'Fayl juda katta (ko‘pi bilan 12 MB).', 'Файл слишком большой (максимум 12 МБ).'],
    ['That file is not a supported audio recording.', 'Bu fayl qo‘llab-quvvatlanadigan audio yozuv emas.', 'Этот файл не является поддерживаемой аудиозаписью.'],
    ['The voice could not be created from this recording. Try a clearer one.', 'Bu yozuvdan ovoz yaratib bo‘lmadi. Aniqroq yozuvni sinab ko‘ring.', 'Не удалось создать голос из этой записи. Попробуйте более чёткую.'],
    ['Too many tries. Please wait a while.', 'Juda ko‘p urinish. Biroz kuting.', 'Слишком много попыток. Подождите.'],
    ['Custom voices are not available right now.', 'Maxsus ovozlar hozircha mavjud emas.', 'Свои голоса сейчас недоступны.'],
    ['Please sign in again.', 'Qayta kiring.', 'Войдите снова.'],
    ['Something went wrong. Please try again.', 'Xatolik yuz berdi. Qayta urinib ko‘ring.', 'Что-то пошло не так. Попробуйте ещё раз.'],
    ['Saving to', 'Saqlanadi:', 'Сохраняется в:'],
    ['Transcript saved to', 'Suhbat matni saqlandi:', 'Расшифровка сохранена в:'],
    ['Voice mode ended after a long silence.', 'Uzoq sukutdan keyin ovozli suhbat tugadi.', 'Голосовой режим завершён после долгой тишины.'],
    ['Voice mode is open on another device.', 'Ovozli suhbat boshqa qurilmada ochilgan.', 'Голосовой режим открыт на другом устройстве.'],
    ['Voice is busy right now. Try again in a moment.', 'Hozir ovozli suhbat band. Birozdan so‘ng urinib ko‘ring.', 'Голосовой режим сейчас занят. Попробуйте чуть позже.'],
    ['Please sign in again to use voice.', 'Ovozdan foydalanish uchun qayta kiring.', 'Войдите снова, чтобы пользоваться голосом.'],
    ['I didn’t catch that — could you say it again?', 'Tushunmadim — qayta aytib bera olasizmi?', 'Не расслышал — повторите, пожалуйста?'],
    // — memory groups —
    ['People', 'Odamlar', 'Люди'],
    ['Preferences', 'Afzalliklar', 'Предпочтения'],
    ['Habits', 'Odatlar', 'Привычки'],
    ['Plans', 'Rejalar', 'Планы'],
    ['Other', 'Boshqa', 'Другое'],
    // — first-run welcome —
    ['Welcome to SHERZ', 'SHERZ’ga xush kelibsiz', 'Добро пожаловать в SHERZ'],
    ['I’m here to think with you, remember what matters and help you get things done. What should I call you?', 'Men siz bilan birga fikrlash, muhim narsalarni eslab qolish va ishlaringizni bitirishda yordam berish uchun shu yerdaman. Sizni qanday chaqiray?', 'Я здесь, чтобы думать вместе с вами, помнить важное и помогать доводить дела до конца. Как к вам обращаться?'],
    ['Your name (optional)', 'Ismingiz (ixtiyoriy)', 'Ваше имя (по желанию)'],
    ['Continue', 'Davom etish', 'Продолжить'],
    ['Skip', 'O‘tkazib yuborish', 'Пропустить'],
    ['How do you want to start?', 'Qanday boshlamoqchisiz?', 'С чего начнём?'],
    ['You can use both at any time.', 'Ikkalasidan ham istalgan payt foydalanishingiz mumkin.', 'Пользоваться можно и тем, и другим в любой момент.'],
    ['Your personal thread. Talk about anything; I remember you over time.', 'Shaxsiy suhbatingiz. Xohlagan narsa haqida gaplashing; men sizni vaqt o‘tishi bilan eslab qolaman.', 'Ваш личный чат. Говорите о чём угодно; я запоминаю вас со временем.'],
    ['A focused place with its own rules and skills, set up for what you do.', 'O‘z qoidalari va ko‘nikmalariga ega, qilayotgan ishingizga moslangan alohida maydon.', 'Отдельное место со своими правилами и навыками, настроенное под ваше дело.'],
    ['Decide later', 'Keyinroq hal qilaman', 'Решу позже'],
    // — sidebar / menu —
    ['Menu', 'Menyu', 'Меню'],
    ['Companion', 'Hamroh', 'Компаньон'],
    ['Your personal thread · always here', 'Shaxsiy suhbatingiz · doim shu yerda', 'Ваш личный чат · всегда рядом'],
    ['Open your SHERZ thread', 'SHERZ suhbatini ochish', 'Открыть ваш чат SHERZ'],
    ['SHERZ — your personal thread', 'SHERZ — sizning shaxsiy suhbatingiz', 'SHERZ — ваш личный чат'],
    ['Work', 'Ish', 'Работа'],
    ['Work Spaces', 'Ish maydonlari', 'Рабочие пространства'],
    ['Your Work Spaces', 'Sizning ish maydonlaringiz', 'Ваши рабочие пространства'],
    ['Choose a Work Space', 'Ish maydonini tanlang', 'Выберите рабочее пространство'],
    ['Choose your Work Space', 'Ish maydoningizni tanlang', 'Выберите своё рабочее пространство'],
    ['Create your Work Space', 'Ish maydoningizni yarating', 'Создайте своё рабочее пространство'],
    ['A job profile with its own rules and skills', 'O‘z qoidalari va ko‘nikmalariga ega ish profili', 'Рабочий профиль со своими правилами и навыками'],
    ['Pick a role or describe yours', 'Rolni tanlang yoki o‘zingizniki haqida yozing', 'Выберите роль или опишите свою'],
    ['You have older Spaces — keep one', 'Eski maydonlaringiz bor — bittasini qoldiring', 'У вас есть старые пространства — оставьте одно'],
    ['Keep one…', 'Bittasini qoldirish…', 'Оставить одно…'],
    ['★ Skills', '★ Ko‘nikmalar', '★ Навыки'],
    ['Skills', 'Ko‘nikmalar', 'Навыки'],
    ['Role & Rules', 'Rol va qoidalar', 'Роль и правила'],
    ['+ Add Persona', '+ Persona qo‘shish', '+ Добавить персону'],
    ['No Work Space yet.', 'Hali ish maydoni yo‘q.', 'Рабочего пространства пока нет.'],
    ['Role {0} · active · {1}', '{0}-rol · faol · {1}', 'Роль {0} · активна · {1}'],
    ['Role {0} · {1}', '{0}-rol · {1}', 'Роль {0} · {1}'],
    ['Projects', 'Loyihalar', 'Проекты'],
    ['New Project', 'Yangi loyiha', 'Новый проект'],
    ['New Project (Ctrl+Shift+O)', 'Yangi loyiha (Ctrl+Shift+O)', 'Новый проект (Ctrl+Shift+O)'],
    ['Project name', 'Loyiha nomi', 'Название проекта'],
    ['e.g. E-commerce Backend', 'masalan, Onlayn do‘kon backend', 'например, бэкенд интернет-магазина'],
    ['Goal / stack', 'Maqsad / texnologiyalar', 'Цель / стек'],
    ['optional', 'ixtiyoriy', 'необязательно'],
    ['Node, Postgres, Stripe…', 'Node, Postgres, Stripe…', 'Node, Postgres, Stripe…'],
    ['Create project', 'Loyiha yaratish', 'Создать проект'],
    ['Cancel', 'Bekor qilish', 'Отмена'],
    ['Search projects…', 'Loyihalarni qidirish…', 'Поиск проектов…'],
    ['Search projects', 'Loyihalarni qidirish', 'Поиск проектов'],
    ['Clear search', 'Qidiruvni tozalash', 'Очистить поиск'],
    ['Close', 'Yopish', 'Закрыть'],
    ['Close menu', 'Menyuni yopish', 'Закрыть меню'],
    ['Menu (chats)', 'Menyu (suhbatlar)', 'Меню (чаты)'],
    ['Conversations', 'Suhbatlar', 'Беседы'],
    ['No projects yet', 'Hali loyiha yo‘q', 'Проектов пока нет'],
    ['A project is a focused workspace for code, architecture or strategy. SHERZ switches to Work mode inside it.', 'Loyiha — kod, arxitektura yoki strategiya uchun alohida ish maydoni. Uning ichida SHERZ Ish rejimiga o‘tadi.', 'Проект — отдельное рабочее место для кода, архитектуры или стратегии. Внутри него SHERZ переходит в рабочий режим.'],
    ['Create your first project', 'Birinchi loyihangizni yarating', 'Создайте первый проект'],
    ['Couldn’t load your workspace. Check the connection.', 'Ish maydoningizni yuklab bo‘lmadi. Ulanishni tekshiring.', 'Не удалось загрузить рабочее пространство. Проверьте соединение.'],
    ['Couldn’t switch the role.', 'Rolni almashtirib bo‘lmadi.', 'Не удалось сменить роль.'],
    ['Couldn’t open the Work Space.', 'Ish maydonini ochib bo‘lmadi.', 'Не удалось открыть рабочее пространство.'],
    ['Second role removed.', 'Ikkinchi rol olib tashlandi.', 'Вторая роль удалена.'],
    ['Your Work Space is set.', 'Ish maydoningiz tayyor.', 'Ваше рабочее пространство готово.'],
    ['Couldn’t rename the project.', 'Loyiha nomini o‘zgartirib bo‘lmadi.', 'Не удалось переименовать проект.'],
    ['Project deleted.', 'Loyiha o‘chirildi.', 'Проект удалён.'],
    ['Couldn’t delete the project.', 'Loyihani o‘chirib bo‘lmadi.', 'Не удалось удалить проект.'],
    ['Show all ({0})', 'Hammasini ko‘rsatish ({0})', 'Показать все ({0})'],
    ['Show less', 'Kamroq ko‘rsatish', 'Показать меньше'],
    // — account card / appearance hub —
    ['Account & appearance', 'Hisob va ko‘rinish', 'Аккаунт и оформление'],
    ['Appearance and tools', 'Ko‘rinish va vositalar', 'Оформление и инструменты'],
    ['Guest', 'Mehmon', 'Гость'],
    ['Guest session', 'Mehmon sessiyasi', 'Гостевой сеанс'],
    ['Not signed in', 'Tizimga kirilmagan', 'Вход не выполнен'],
    ['Signed in · active', 'Tizimga kirgan · faol', 'Вы вошли · активно'],
    ['Guest · temporary', 'Mehmon · vaqtinchalik', 'Гость · временно'],
    ['Server · active', 'Server · faol', 'Сервер · работает'],
    ['Server · unreachable', 'Server · ulanib bo‘lmadi', 'Сервер · недоступен'],
    ['Server · checking…', 'Server · tekshirilmoqda…', 'Сервер · проверка…'],
    ['Log out', 'Chiqish', 'Выйти'],
    ['Sign in with Google to keep your chats', 'Suhbatlaringizni saqlash uchun Google orqali kiring', 'Войдите через Google, чтобы сохранить чаты'],
    ['Appearance', 'Ko‘rinish', 'Оформление'],
    ['Theme', 'Mavzu', 'Тема'],
    ['System', 'Tizim', 'Системная'],
    ['Dark', 'Qorong‘i', 'Тёмная'],
    ['Light', 'Yorug‘', 'Светлая'],
    ['Accent glow', 'Urg‘u rangi', 'Цвет акцента'],
    ['Violet', 'Binafsha', 'Фиолетовый'],
    ['Emerald', 'Zumrad', 'Изумрудный'],
    ['Neon Blue', 'Neon ko‘k', 'Неоновый синий'],
    ['Auto', 'Avto', 'Авто'],
    ['Auto: violet for your SHERZ thread, emerald for projects', 'Avto: SHERZ suhbati uchun binafsha, loyihalar uchun zumrad', 'Авто: фиолетовый для вашего чата SHERZ, изумрудный для проектов'],
    ['Language', 'Til', 'Язык'],
    ['🗑 Delete this project', '🗑 Bu loyihani o‘chirish', '🗑 Удалить этот проект'],
    ['↻ Refresh', '↻ Yangilash', '↻ Обновить'],
    // — top bar / status / brain panel —
    ['Here', 'Shu yerda', 'Здесь'],
    ['Thinking', 'O‘ylamoqda', 'Думает'],
    ['Transcribing', 'Matnga aylantirmoqda', 'Расшифровка'],
    ['Listening', 'Tinglamoqda', 'Слушает'],
    ['Replying', 'Javob bermoqda', 'Отвечает'],
    ['Speaking', 'Gapirmoqda', 'Говорит'],
    ['Brain', 'Miya', 'Мозг'],
    ['Brain panel', 'Miya paneli', 'Панель мозга'],
    ['Active Model', 'Faol model', 'Активная модель'],
    ['Thinking Mode', 'Fikrlash rejimi', 'Режим мышления'],
    ['Shared learning', 'Birgalikda o‘rganish', 'Совместное обучение'],
    ['Learn from other professionals', 'Boshqa mutaxassislardan o‘rganish', 'Учиться у других специалистов'],
    ['Learn from verified solutions across all work spaces. When you confirm that an answer worked, only the anonymized method is shared — never your name, personal data, or private files. Off by default.', 'Barcha ish maydonlaridagi tasdiqlangan yechimlardan o‘rganing. Javob ishlaganini tasdiqlasangiz, faqat anonim usul ulashiladi — ismingiz, shaxsiy ma’lumotlaringiz yoki maxfiy fayllaringiz hech qachon. Odatda o‘chiq.', 'Учитесь на проверенных решениях из всех рабочих пространств. Когда вы подтверждаете, что ответ сработал, делится только обезличенный метод — никогда ваше имя, личные данные или частные файлы. По умолчанию выключено.'],
    ['Remove my contributions', 'Hissamni o‘chirish', 'Удалить мой вклад'],
    ['What SHERZ remembers', 'SHERZ nimalarni eslab qoladi', 'Что помнит SHERZ'],
    ['Things SHERZ has learned about you. Change or remove anything — it is yours.', 'SHERZ siz haqingizda bilib olgan narsalar. Xohlaganingizni o‘zgartiring yoki o‘chiring — bu sizniki.', 'Что SHERZ узнал о вас. Меняйте или удаляйте что угодно — это ваше.'],
    ['Nothing yet. As we talk, what matters to you shows up here.', 'Hozircha hech narsa yo‘q. Suhbatlashganimiz sari siz uchun muhim narsalar shu yerda paydo bo‘ladi.', 'Пока пусто. По мере разговора здесь появится то, что важно для вас.'],
    ['Could not load your memory.', 'Xotirani yuklab bo‘lmadi.', 'Не удалось загрузить память.'],
    ['Forget', 'Unutish', 'Забыть'],
    ['Search memory', 'Xotiradan qidirish', 'Поиск по памяти'],
    ['How SHERZ grows', 'SHERZ qanday o‘sadi', 'Как растёт SHERZ'],
    ['How I’ve adapted to you', 'Sizga qanday moslashdim', 'Как я подстроился под вас'],
    ['Still getting to know your style…', 'Uslubingizni hali o‘rganmoqdaman…', 'Пока изучаю ваш стиль…'],
    ['Your rules', 'Sizning qoidalaringiz', 'Ваши правила'],
    ['+ Add', '+ Qo‘shish', '+ Добавить'],
    ['+ Teach', '+ O‘rgatish', '+ Научить'],
    ['Taught to me', 'Menga o‘rgatilganlar', 'Чему вы меня научили'],
    ['Nothing yet. Tell me how you like things.', 'Hozircha yo‘q. Nimani qanday yoqtirishingizni ayting.', 'Пока ничего. Скажите, как вам нравится.'],
    ['Nothing taught yet. Show me a habit or a routine.', 'Hali hech narsa o‘rgatilmagan. Odat yoki tartibni ko‘rsating.', 'Пока ничему не учили. Покажите привычку или порядок действий.'],
    ['Forget what I learned about my style', 'Uslubim haqida o‘rganganlarimni unutish', 'Забыть, что я узнал о вашем стиле'],
    ['Forget everything I learned about your style?', 'Uslubingiz haqida o‘rganganlarimning hammasini unutaymi?', 'Забыть всё, что я узнал о вашем стиле?'],
    ['Name', 'Nomi', 'Название'],
    ['When (optional)', 'Qachon (ixtiyoriy)', 'Когда (необязательно)'],
    ['Steps, one per line', 'Qadamlar, har biri yangi qatorda', 'Шаги, каждый с новой строки'],
    ['Could not save. Check the connection and try again.', 'Saqlab bo‘lmadi. Ulanishni tekshirib, qayta urinib ko‘ring.', 'Не удалось сохранить. Проверьте соединение и повторите.'],
    ['Curious', 'Qiziquvchan', 'Любопытный'],
    ['Learning you', 'Sizni o‘rganmoqda', 'Узнаёт вас'],
    ['In sync', 'Hamohang', 'На одной волне'],
    ['First conversation', 'Birinchi suhbat', 'Первый разговор'],
    ['Learned its first thing about you', 'Siz haqingizda birinchi narsani bildi', 'Узнал первое о вас'],
    ['Knows 10 things about you', 'Siz haqingizda 10 ta narsani biladi', 'Знает о вас 10 вещей'],
    ['You told it how you like things', 'Nimani qanday yoqtirishingizni aytdingiz', 'Вы рассказали, как вам нравится'],
    ['You taught it something', 'Siz unga nimadir o‘rgatdingiz', 'Вы чему-то его научили'],
    ['Five things taught', 'Beshta narsa o‘rgatildi', 'Пять вещей показано'],
    ['Three days together', 'Birga uch kun', 'Три дня вместе'],
    ['A week together', 'Birga bir hafta', 'Неделя вместе'],
    ['Started to learn your ways', 'Odatlaringizni o‘rgana boshladi', 'Начал узнавать ваши привычки'],
    ['In sync with you', 'Siz bilan hamohang', 'На одной волне с вами'],
    ['Formal, polite', 'Rasmiy, xushmuomala', 'Формальный, вежливый'],
    ['Casual, relaxed', 'Oddiy, erkin', 'Неформальный, расслабленный'],
    ['Energetic', 'Baquvvat', 'Энергичный'],
    ['Calm, low-key', 'Xotirjam, sokin', 'Спокойный, сдержанный'],
    ['Enjoys humor', 'Hazilni yoqtiradi', 'Любит юмор'],
    ['Direct, to the point', 'Aniq, to‘g‘ridan-to‘g‘ri', 'Прямой, по делу'],
    ['Prefers a softer approach', 'Yumshoqroq yondashuvni afzal ko‘radi', 'Предпочитает мягкий подход'],
    ['Growth', 'O‘sish', 'Рост'],
    ['e.g. Call me Ali', 'masalan: Meni Ali deb chaqiring', 'например: Называйте меня Али'],
    ['Give it a short name.', 'Qisqa nom bering.', 'Дайте короткое название.'],
    ['Choose one video, or up to 4 pictures — not both.', 'Bitta video yoki 4 tagacha rasm tanlang — ikkalasini birga emas.', 'Выберите одно видео или до 4 картинок — не вместе.'],
    ['Please choose pictures or a video.', 'Rasm yoki video tanlang.', 'Выберите картинки или видео.'],
    ['You can attach up to 4 pictures at once.', 'Bir vaqtda 4 tagacha rasm biriktirish mumkin.', 'Можно прикрепить до 4 картинок сразу.'],
    ['That video is too large (max 300 MB).', 'Video juda katta (eng ko‘pi bilan 300 MB).', 'Видео слишком большое (максимум 300 МБ).'],
    ['That video is longer than 5 minutes. Please choose a shorter one.', 'Video 5 daqiqadan uzun. Qisqaroq video tanlang.', 'Видео длиннее 5 минут. Выберите покороче.'],
    ['I could not read that file. Try an MP4 or MOV from your phone, or a picture.', 'Faylni o‘qiy olmadim. Telefondan MP4 yoki MOV, yoki rasm yuboring.', 'Не удалось прочитать файл. Попробуйте MP4 или MOV с телефона либо картинку.'],
    ['Attach pictures or a video', 'Rasm yoki video biriktirish', 'Прикрепить картинки или видео'],
    ['Keep', 'Qoldirish', 'Оставить'],
    ['Try again', 'Qayta urinish', 'Повторить'],
    ['Sign in to take part.', 'Qatnashish uchun tizimga kiring.', 'Войдите, чтобы участвовать.'],
    ['Not available yet on this server.', 'Bu serverda hozircha mavjud emas.', 'Пока недоступно на этом сервере.'],
    ['Could not load this setting. Tap to try again.', 'Sozlamani yuklab bo‘lmadi. Qayta urinish uchun bosing.', 'Не удалось загрузить настройку. Нажмите, чтобы повторить.'],
    ['Can’t reach the server right now. Tap to try again.', 'Hozir serverga ulanib bo‘lmayapti. Qayta urinish uchun bosing.', 'Сейчас не удаётся связаться с сервером. Нажмите, чтобы повторить.'],
    ['Can’t reach the server — tap to retry', 'Serverga ulanib bo‘lmadi — qayta urinish uchun bosing', 'Нет связи с сервером — нажмите, чтобы повторить'],
    ['Month', 'Oy', 'Месяц'],
    ['Year', 'Yil', 'Год'],
    ['One quick thing', 'Bitta qisqa savol', 'Один короткий вопрос'],
    ['Your birth month and year. SHERZ is for people aged 13 and over. We never ask for the exact day.', 'Tug‘ilgan oy va yilingiz. SHERZ 13 yosh va undan katta foydalanuvchilar uchun. Aniq kunni so‘ramaymiz.', 'Месяц и год рождения. SHERZ — для людей от 13 лет. Точный день мы не спрашиваем.'],
    ['SHERZ is for people aged 13 and over', 'SHERZ 13 yosh va undan katta foydalanuvchilar uchun', 'SHERZ — для людей от 13 лет'],
    ['Please come back when you are 13. Nothing about you has been saved.', '13 yoshga to‘lganingizda qaytib keling. Siz haqingizda hech narsa saqlanmadi.', 'Возвращайтесь, когда вам исполнится 13. О вас ничего не сохранено.'],
    ['Could not save. Check the connection and try again.', 'Saqlab bo‘lmadi. Ulanishni tekshirib, qayta urinib ko‘ring.', 'Не удалось сохранить. Проверьте соединение и повторите.'],
    ['Security & data', 'Xavfsizlik va ma’lumotlar', 'Безопасность и данные'],
    ['Devices, alerts, download or delete my data', 'Qurilmalar, ogohlantirishlar, ma’lumotlarni yuklab olish yoki o‘chirish', 'Устройства, оповещения, скачать или удалить мои данные'],
    ['Needs your attention', 'Diqqatingizni talab qiladi', 'Требует внимания'],
    ['A new device signed in to your account: {0}', 'Hisobingizga yangi qurilma kirdi: {0}', 'В ваш аккаунт вошло новое устройство: {0}'],
    ['Unknown device', 'Noma’lum qurilma', 'Неизвестное устройство'],
    ['Several wrong passwords were tried on your account. Sign-in was paused for 15 minutes.', 'Hisobingizda bir necha marta noto‘g‘ri parol kiritildi. Kirish 15 daqiqaga to‘xtatildi.', 'В вашем аккаунте несколько раз ввели неверный пароль. Вход приостановлен на 15 минут.'],
    ['Someone tried a wrong password {0} times before a successful sign-in.', 'Muvaffaqiyatli kirishdan oldin {0} marta noto‘g‘ri parol kiritildi.', 'Перед успешным входом {0} раз ввели неверный пароль.'],
    ['If this was not you, sign out the other devices below.', 'Agar bu siz bo‘lmasangiz, quyida boshqa qurilmalardan chiqing.', 'Если это были не вы, выйдите на других устройствах ниже.'],
    ['Your devices', 'Qurilmalaringiz', 'Ваши устройства'],
    ['This device', 'Shu qurilma', 'Это устройство'],
    ['Last active {0}', 'Oxirgi faollik: {0}', 'Последняя активность: {0}'],
    ['Sign out', 'Chiqish', 'Выйти'],
    ['Sign out all other devices', 'Boshqa barcha qurilmalardan chiqish', 'Выйти на всех других устройствах'],
    ['Tap again to confirm', 'Tasdiqlash uchun yana bosing', 'Нажмите ещё раз для подтверждения'],
    ['No devices yet.', 'Hozircha qurilma yo‘q.', 'Пока нет устройств.'],
    ['Recent activity', 'So‘nggi faollik', 'Недавняя активность'],
    ['Nothing yet.', 'Hozircha hech narsa yo‘q.', 'Пока ничего.'],
    ['Account created', 'Hisob yaratildi', 'Аккаунт создан'],
    ['Signed in', 'Kirildi', 'Вход выполнен'],
    ['Signed in with Google', 'Google orqali kirildi', 'Вход через Google'],
    ['Wrong password attempt', 'Noto‘g‘ri parol urinishi', 'Попытка с неверным паролем'],
    ['Sign-in paused after wrong passwords', 'Noto‘g‘ri parollardan keyin kirish to‘xtatildi', 'Вход приостановлен после неверных паролей'],
    ['Signed in after wrong passwords', 'Noto‘g‘ri parollardan keyin kirildi', 'Вход после неверных паролей'],
    ['New device', 'Yangi qurilma', 'Новое устройство'],
    ['Device signed out', 'Qurilmadan chiqildi', 'Устройство отключено'],
    ['Data downloaded', 'Ma’lumotlar yuklab olindi', 'Данные скачаны'],
    ['Age confirmed', 'Yosh tasdiqlandi', 'Возраст подтверждён'],
    ['Your data', 'Ma’lumotlaringiz', 'Ваши данные'],
    ['Born {0}', 'Tug‘ilgan: {0}', 'Рождение: {0}'],
    ['Download my data', 'Ma’lumotlarimni yuklab olish', 'Скачать мои данные'],
    ['Preparing…', 'Tayyorlanmoqda…', 'Готовится…'],
    ['A file with everything SHERZ keeps about you: chats, memory, Work Spaces and settings.', 'SHERZ siz haqingizda saqlaydigan hamma narsa bitta faylda: suhbatlar, xotira, Work Space va sozlamalar.', 'Файл со всем, что SHERZ хранит о вас: чаты, память, Work Space и настройки.'],
    ['Delete my account', 'Hisobimni o‘chirish', 'Удалить мой аккаунт'],
    ['This permanently deletes your account, chats, memory, Work Spaces and files. It cannot be undone.', 'Hisobingiz, suhbatlar, xotira, Work Space va fayllar butunlay o‘chiriladi. Buni qaytarib bo‘lmaydi.', 'Аккаунт, чаты, память, Work Space и файлы будут удалены навсегда. Это нельзя отменить.'],
    ['Type DELETE to confirm', 'Tasdiqlash uchun DELETE deb yozing', 'Для подтверждения введите DELETE'],
    ['Password', 'Parol', 'Пароль'],
    ['Delete everything', 'Hammasini o‘chirish', 'Удалить всё'],
    ['Type DELETE exactly as shown.', 'DELETE so‘zini aynan shunday yozing.', 'Введите DELETE точно как показано.'],
    ['That password is not correct.', 'Parol noto‘g‘ri.', 'Неверный пароль.'],
    ['Could not delete. Try again.', 'O‘chirib bo‘lmadi. Qayta urinib ko‘ring.', 'Не удалось удалить. Попробуйте снова.'],
    ['Could not load this. Check the connection and try again.', 'Yuklab bo‘lmadi. Ulanishni tekshirib, qayta urinib ko‘ring.', 'Не удалось загрузить. Проверьте соединение и попробуйте снова.'],
    ['Something went wrong. Check the connection and try again.', 'Xatolik yuz berdi. Ulanishni tekshirib, qayta urinib ko‘ring.', 'Что-то пошло не так. Проверьте соединение и попробуйте снова.'],
    ['Loading…', 'Yuklanmoqda…', 'Загрузка…'],
    ['Your birth month and year', 'Tug‘ilgan oy va yilingiz', 'Месяц и год рождения'],
    ['Couldn’t turn your voice into text: {0}', 'Ovozni matnga aylantirib bo‘lmadi: {0}', 'Не удалось превратить голос в текст: {0}'],
    ['Can’t reach the server. Check the connection and try again.', 'Serverga ulanib bo‘lmadi. Ulanishni tekshirib, qayta urinib ko‘ring.', 'Нет связи с сервером. Проверьте соединение и попробуйте снова.'],
    ['Couldn’t send your voice: {0}', 'Ovozni yuborib bo‘lmadi: {0}', 'Не удалось отправить голос: {0}'],
    ['On. Only anonymized methods are shared.', 'Yoqildi. Faqat anonim usullar ulashiladi.', 'Включено. Делятся только обезличенные методы.'],
    ['Off. Nothing more is shared.', 'O‘chirildi. Boshqa hech narsa ulashilmaydi.', 'Выключено. Больше ничего не передаётся.'],
    ['Your contributions were removed.', 'Hissangiz o‘chirildi.', 'Ваш вклад удалён.'],
    ['Personal thread & Long-Term Memory', 'Shaxsiy suhbat va uzoq muddatli xotira', 'Личный чат и долговременная память'],
    ['Work mode', 'Ish rejimi', 'Рабочий режим'],
    ['SHERZ holati', 'SHERZ holati', 'Состояние SHERZ'],
    // — composer —
    ['Ask anything...', 'Istalgan narsani so‘rang...', 'Спросите что угодно...'],
    ['Describe the task or paste code...', 'Vazifani tasvirlang yoki kodni joylang...', 'Опишите задачу или вставьте код...'],
    ['What’s on your mind?', 'Nima o‘ylayapsan?', 'О чём думаешь?'],
    ['Say what’s inside — I’m listening.', 'Ichingdagini ayt — men tinglayman.', 'Расскажи, что на душе — я слушаю.'],
    ['What happened today?', 'Bugun nimalar bo‘ldi?', 'Что сегодня было?'],
    ['Got a problem? We’ll solve it together.', 'Bir muammo bormi? Birga yechamiz.', 'Есть проблема? Решим вместе.'],
    ['Shall we just talk?', 'Shunchaki gaplashamizmi?', 'Просто поговорим?'],
    ['You are offline. SHERZ will reconnect by itself.', 'Internet yo‘q. SHERZ o‘zi qayta ulanadi.', 'Нет интернета. SHERZ подключится сам.'],
    ['Back online', 'Internet qaytdi', 'Связь восстановлена'],
    ['Desktop app', 'Kompyuter ilovasi', 'Приложение для компьютера'],
    ['Files on this computer', 'Shu kompyuterdagi fayllar', 'Файлы на этом компьютере'],
    ['Choose one folder SHERZ may work with. It cannot open anything outside it, and it asks for your approval first.', 'SHERZ ishlashi mumkin bo‘lgan bitta papkani tanlang. Undan tashqarida hech narsani ocholmaydi va avval ruxsatingizni so‘raydi.', 'Выберите одну папку, с которой SHERZ может работать. Вне её он ничего открыть не сможет и сначала спросит разрешения.'],
    ['SHERZ can only work inside this folder. Old copies of deleted or replaced files are kept in its .sherz-trash folder.', 'SHERZ faqat shu papka ichida ishlay oladi. O‘chirilgan yoki almashtirilgan fayllarning eski nusxalari undagi .sherz-trash papkasida saqlanadi.', 'SHERZ может работать только внутри этой папки. Старые копии удалённых и заменённых файлов хранятся в её папке .sherz-trash.'],
    ['This computer is linked to another SHERZ account. Choose a folder to link it to yours.', 'Bu kompyuter boshqa SHERZ akkauntiga ulangan. O‘zingiznikiga ulash uchun papka tanlang.', 'Этот компьютер привязан к другому аккаунту SHERZ. Выберите папку, чтобы привязать его к своему.'],
    ['That folder is too big to share. Choose one folder inside it.', 'Bu papka ulashish uchun juda katta. Uning ichidan bitta papka tanlang.', 'Эта папка слишком большая для доступа. Выберите одну папку внутри неё.'],
    ['That folder holds system files or keys. Choose another one.', 'Bu papkada tizim fayllari yoki kalitlar bor. Boshqasini tanlang.', 'В этой папке системные файлы или ключи. Выберите другую.'],
    ['Could not connect: {0}', 'Ulab bo‘lmadi: {0}', 'Не удалось подключить: {0}'],
    ['Choose folder', 'Papka tanlash', 'Выбрать папку'],
    ['Change folder', 'Papkani almashtirish', 'Сменить папку'],
    ['Pause', 'To‘xtatib turish', 'Пауза'],
    ['Resume', 'Davom ettirish', 'Продолжить'],
    ['Paused', 'To‘xtatilgan', 'На паузе'],
    ['Disconnect', 'Uzish', 'Отключить'],
    ['Online', 'Onlayn', 'Онлайн'],
    ['Keep running in the tray when closed', 'Yopilganda tray da ishlashda qolsin', 'Работать в трее после закрытия'],
    ['Start with the computer', 'Kompyuter bilan birga ishga tushsin', 'Запускать вместе с компьютером'],
    ['Hotkey: {0}', 'Tezkor tugma: {0}', 'Горячая клавиша: {0}'],
    ['SHERZ can make mistakes.', 'SHERZ xato qilishi mumkin.', 'SHERZ может ошибаться.'],
    ['Tap to talk', 'Gapirish uchun bosing', 'Нажмите, чтобы говорить'],
    ['Chat bar', 'Yozish paneli', 'Панель ввода'],
    ['Toggle chat bar', 'Yozish panelini almashtirish', 'Показать/скрыть панель ввода'],
    ['↓ Latest', '↓ Eng so‘nggisi', '↓ К последнему'],
    // — Work Space chat card —
    ['Work Space', 'Ish maydoni', 'Рабочее пространство'],
    ['This Space has its own role, rules and skills, separate from your personal SHERZ thread. Teach it procedures and it will use them when your message matches.', 'Bu maydonning o‘z roli, qoidalari va ko‘nikmalari bor — shaxsiy SHERZ suhbatingizdan alohida. Unga tartib-qoidalarni o‘rgating, xabaringizga mos kelganda ulardan foydalanadi.', 'У этого пространства своя роль, правила и навыки — отдельно от вашего личного чата SHERZ. Научите его процедурам, и он будет применять их, когда сообщение подойдёт.'],
    ['What can you do here?', 'Bu yerda nima qila olasan?', 'Что ты умеешь здесь?'],
    ['Teach a skill', 'Ko‘nikma o‘rgatish', 'Научить навыку'],
    ['Edit this Space', 'Bu maydonni tahrirlash', 'Изменить это пространство'],
    // — Work Space create / edit sheet —
    ['New Work Space', 'Yangi ish maydoni', 'Новое рабочее пространство'],
    ['Add a second role', 'Ikkinchi rol qo‘shish', 'Добавить вторую роль'],
    ['Profile', 'Profil', 'Профиль'],
    ['Describe your role', 'O‘z rolingizni tasvirlang', 'Опишите свою роль'],
    ['e.g. customs broker, ward nurse, wedding photographer…', 'masalan, bojxona brokeri, hamshira, to‘y fotografi…', 'например, таможенный брокер, медсестра, свадебный фотограф…'],
    ['✨ Generate', '✨ Yaratish', '✨ Сгенерировать'],
    ['or pick a role', 'yoki rolni tanlang', 'или выберите роль'],
    ['Role categories', 'Rol toifalari', 'Категории ролей'],
    ['Name', 'Nomi', 'Название'],
    ['Name of this Work Space', 'Bu ish maydonining nomi', 'Название этого пространства'],
    ['Role', 'Rol', 'Роль'],
    ['what SHERZ acts as', 'SHERZ kim sifatida ishlaydi', 'кем выступает SHERZ'],
    ['e.g. Customs clearance assistant', 'masalan, bojxona rasmiylashtiruvi yordamchisi', 'например, помощник по таможенному оформлению'],
    ['Instructions', 'Ko‘rsatmalar', 'Инструкции'],
    ['your rules for this Space', 'bu maydon uchun qoidalaringiz', 'ваши правила для этого пространства'],
    ['How should SHERZ work here? Formats, rules, things to never do…', 'SHERZ bu yerda qanday ishlashi kerak? Formatlar, qoidalar, hech qachon qilinmaydigan ishlar…', 'Как SHERZ должен здесь работать? Форматы, правила, чего никогда не делать…'],
    ['~{0} tokens added to every message · {1}/{2} characters of instructions', 'Har bir xabarga ~{0} token qo‘shiladi · ko‘rsatmalar {1}/{2} belgi', 'К каждому сообщению добавляется ~{0} токенов · инструкции {1}/{2} символов'],
    ['Work style', 'Ish uslubi', 'Стиль работы'],
    ['Balanced', 'Muvozanatli', 'Сбалансированный'],
    ['Clear all-rounder for everyday work', 'Kundalik ish uchun aniq va ko‘p qirrali', 'Понятный универсал для повседневной работы'],
    ['Analytical', 'Tahliliy', 'Аналитический'],
    ['Structured reasoning, numbers, assumptions, sources', 'Tuzilgan fikrlash, raqamlar, farazlar, manbalar', 'Структурное мышление, цифры, допущения, источники'],
    ['Technical / Code', 'Texnik / Kod', 'Технический / Код'],
    ['Complete code, minimal diffs, edge cases', 'To‘liq kod, minimal o‘zgarishlar, chekka holatlar', 'Полный код, минимальные правки, крайние случаи'],
    ['Fast operational', 'Tezkor operativ', 'Быстрый оперативный'],
    ['Short, action-first, checklists and ready-to-send text', 'Qisqa, harakatga yo‘naltirilgan, cheklistlar va yuborishga tayyor matn', 'Коротко, сразу к делу, чек-листы и готовые к отправке тексты'],
    ['Formal corporate', 'Rasmiy korporativ', 'Официально-деловой'],
    ['Polished, precise, neutral business register', 'Sayqallangan, aniq, neytral ish uslubi', 'Выверенный, точный, нейтральный деловой тон'],
    ['Create Work Space', 'Ish maydonini yaratish', 'Создать пространство'],
    ['Add role', 'Rolni qo‘shish', 'Добавить роль'],
    ['Save', 'Saqlash', 'Сохранить'],
    ['Save changes', 'O‘zgarishlarni saqlash', 'Сохранить изменения'],
    ['Archive', 'Arxivlash', 'В архив'],
    ['Delete forever', 'Butunlay o‘chirish', 'Удалить навсегда'],
    ['Remove this role', 'Bu rolni olib tashlash', 'Убрать эту роль'],
    ['Custom role & workflow', 'Maxsus rol va ish tartibi', 'Своя роль и процессы'],
    ['Your own role', 'O‘zingizning rolingiz', 'Ваша собственная роль'],
    ['Role / profession title', 'Rol / kasb nomi', 'Роль / название профессии'],
    ['e.g. Customs broker, Amazon seller, Architect', 'masalan, bojxona brokeri, Amazon sotuvchisi, arxitektor', 'например, таможенный брокер, продавец на Amazon, архитектор'],
    ['What do you do?', 'Nima ish qilasiz?', 'Чем вы занимаетесь?'],
    ['responsibilities, tools, rules', 'vazifalar, vositalar, qoidalar', 'обязанности, инструменты, правила'],
    ['Your daily tasks, tools you use, rules you follow, who you work with…', 'Kundalik vazifalaringiz, ishlatadigan vositalaringiz, amal qiladigan qoidalaringiz, kim bilan ishlashingiz…', 'Ваши ежедневные задачи, инструменты, правила, с кем вы работаете…'],
    ['✨ Build my role', '✨ Rolimni yaratish', '✨ Создать мою роль'],
    ['Building…', 'Yaratilmoqda…', 'Создаю…'],
    ['Enter your role or profession title.', 'Rolingiz yoki kasbingiz nomini kiriting.', 'Введите название роли или профессии.'],
    ['Built for “{0}”. Review and edit the fields below, then create.', '“{0}” uchun tayyorlandi. Quyidagi maydonlarni ko‘rib chiqing, tahrirlang, so‘ng yarating.', 'Создано для «{0}». Проверьте и измените поля ниже, затем создайте.'],
    ['AI isn’t available right now, so I used your own words. Review and edit below.', 'AI hozir mavjud emas, shuning uchun o‘zingiz yozgan so‘zlardan foydalandim. Quyida ko‘rib chiqing va tahrirlang.', 'ИИ сейчас недоступен, поэтому я использовал ваши слова. Проверьте и измените ниже.'],
    ['No matching role. Pick “Other” to describe yours, or describe it above.', 'Mos rol topilmadi. “Boshqa” ni tanlab o‘zingiznikini yozing yoki yuqorida tasvirlang.', 'Подходящей роли нет. Выберите «Другое», чтобы описать свою, или опишите её выше.'],
    ['Featured roles. Search, or choose a field, to see more. Not listed? Pick “Other”.', 'Tanlangan rollar. Ko‘proq ko‘rish uchun qidiring yoki sohani tanlang. Ro‘yxatda yo‘qmi? “Boshqa” ni tanlang.', 'Избранные роли. Найдите роль или выберите сферу, чтобы увидеть больше. Нет в списке? Выберите «Другое».'],
    ['Loading roles… If nothing appears, check the connection. “Other” works without the list.', 'Rollar yuklanmoqda… Hech narsa chiqmasa, ulanishni tekshiring. “Boshqa” ro‘yxatsiz ham ishlaydi.', 'Загрузка ролей… Если ничего не появилось, проверьте соединение. «Другое» работает и без списка.'],
    ['Search roles…', 'Rollarni qidirish…', 'Поиск ролей…'],
    ['All', 'Hammasi', 'Все'],
    ['Featured roles. Search, or choose a field, to see more. You can also describe any role above.', 'Tanlangan rollar. Ko‘proq ko‘rish uchun qidiring yoki sohani tanlang. Istalgan rolni yuqorida tasvirlashingiz ham mumkin.', 'Избранные роли. Найдите роль или выберите сферу, чтобы увидеть больше. Любую роль можно также описать выше.'],
    ['No matching role. Describe your role above and SHERZ will build it for you.', 'Mos rol topilmadi. Rolingizni yuqorida tasvirlang, SHERZ uni siz uchun yaratadi.', 'Подходящей роли нет. Опишите свою роль выше, и SHERZ создаст её для вас.'],
    ['Business & Management', 'Biznes va boshqaruv', 'Бизнес и управление'],
    ['Legal & Compliance', 'Huquq va komplayens', 'Право и комплаенс'],
    ['Healthcare Administration', 'Sog‘liqni saqlashni boshqarish', 'Администрирование здравоохранения'],
    ['Customer Support', 'Mijozlarni qo‘llab-quvvatlash', 'Поддержка клиентов'],
    ['Marketing & Content', 'Marketing va kontent', 'Маркетинг и контент'],
    ['Finance & Trading', 'Moliya va treyding', 'Финансы и трейдинг'],
    ['Research & Education', 'Tadqiqot va ta’lim', 'Исследования и образование'],
    ['Logistics & Operations', 'Logistika va operatsiyalar', 'Логистика и операции'],
    ['Business manager', 'Biznes menejer', 'Бизнес-менеджер'],
    ['Project manager', 'Loyiha menejeri', 'Менеджер проектов'],
    ['Legal consultant', 'Yuridik maslahatchi', 'Юридический консультант'],
    ['Compliance & policy analyst', 'Komplayens va siyosat tahlilchisi', 'Аналитик по комплаенсу и политикам'],
    ['Healthcare administrator', 'Sog‘liqni saqlash administratori', 'Администратор здравоохранения'],
    ['Medical literature reader', 'Tibbiy adabiyot tahlilchisi', 'Аналитик медицинской литературы'],
    ['Financial trader', 'Moliyaviy treyder', 'Финансовый трейдер'],
    ['Content creator', 'Kontent yaratuvchi', 'Создатель контента'],
    ['Customer support specialist', 'Mijozlarni qo‘llab-quvvatlash mutaxassisi', 'Специалист поддержки клиентов'],
    ['Customer success manager', 'Mijozlar muvaffaqiyati menejeri', 'Менеджер по успеху клиентов'],
    ['Logistics', 'Logistika', 'Логистика'],
    ['Finance & Economics', 'Moliya va iqtisodiyot', 'Финансы и экономика'],
    ['Software Engineering', 'Dasturiy injiniring', 'Разработка ПО'],
    ['Creative & Marketing', 'Ijod va marketing', 'Творчество и маркетинг'],
    ['Academic', 'Akademik', 'Академическое'],
    // — skills —
    ['Teach a skill', 'Ko‘nikma o‘rgatish', 'Научить навыку'],
    ['Skill name, e.g. Weekly report', 'Ko‘nikma nomi, masalan, Haftalik hisobot', 'Название навыка, например, Еженедельный отчёт'],
    ['One line: when to use it', 'Bir qatorda: qachon ishlatiladi', 'Одной строкой: когда применять'],
    ['Steps, one per line', 'Qadamlar, har biri yangi qatorda', 'Шаги, каждый с новой строки'],
    ['Trigger words, comma separated (optional)', 'Ishga tushiruvchi so‘zlar, vergul bilan (ixtiyoriy)', 'Ключевые слова через запятую (необязательно)'],
    ['Save skill', 'Ko‘nikmani saqlash', 'Сохранить навык'],
    ['Cancel edit', 'Tahrirni bekor qilish', 'Отменить правку'],
    // — pick-one dialog —
    ['Keep this Work Space', 'Shu ish maydonini qoldirish', 'Оставить это пространство'],
    ['Optional: add another as your second role', 'Ixtiyoriy: yana birini ikkinchi rol sifatida qo‘shing', 'По желанию: добавьте ещё одно как вторую роль'],
    ['Later', 'Keyinroq', 'Позже'],
    // — files / plan cards / progress —
    ['Approve & Execute', 'Tasdiqlash va bajarish', 'Одобрить и выполнить'],
    ['Reject', 'Rad etish', 'Отклонить'],
    ['Edit', 'Tahrirlash', 'Изменить'],
    ['Running…', 'Bajarilmoqda…', 'Выполняется…'],
    ['✓ Executed', '✓ Bajarildi', '✓ Выполнено'],
    ['✗ Stopped — a step failed', '✗ To‘xtadi — bir qadam bajarilmadi', '✗ Остановлено — шаг не удался'],
    ['Rejected — nothing was run', 'Rad etildi — hech narsa bajarilmadi', 'Отклонено — ничего не выполнялось'],
    ['Expired — nothing was run', 'Muddati o‘tdi — hech narsa bajarilmadi', 'Истекло — ничего не выполнялось'],
    ['✓ Created — you asked for it in this chat', '✓ Yaratildi — buni shu suhbatda so‘ragansiz', '✓ Создано — вы попросили об этом в этом чате'],
    ['✓ Created — you asked for it in this chat · saved to your device', '✓ Yaratildi — buni shu suhbatda so‘ragansiz · qurilmangizga saqlandi', '✓ Создано — вы попросили об этом в этом чате · сохранено на устройство'],
    ['Why didn’t SHERZ ask first?', 'SHERZ nega avval so‘ramadi?', 'Почему SHERZ не спросил сначала?'],
    ['Low risk', 'Past xavf', 'Низкий риск'],
    ['Medium risk', 'O‘rtacha xavf', 'Средний риск'],
    ['High risk', 'Yuqori xavf', 'Высокий риск'],
    ['Runs on your computer', 'Kompyuteringizda bajariladi', 'Выполняется на вашем компьютере'],
    ['⬇ Download {0}', '⬇ {0} yuklab olish', '⬇ Скачать {0}'],
    ['Download failed — it may have been deleted', 'Yuklab bo‘lmadi — o‘chirilgan bo‘lishi mumkin', 'Не удалось скачать — возможно, файл удалён'],
    ['The picture could not be shown — use Download.', 'Rasmni ko‘rsatib bo‘lmadi — «Yuklab olish» dan foydalaning.', 'Не удалось показать картинку — используйте «Скачать».'],
    ['The picture is not available any more (it may have been deleted).', 'Rasm endi mavjud emas (o‘chirilgan bo‘lishi mumkin).', 'Картинка больше недоступна (возможно, удалена).'],
    ['🎨 Generating the picture…', '🎨 Rasm chizilmoqda…', '🎨 Рисую картинку…'],
    ['⏳ Generating {0}…', '⏳ {0} yaratilmoqda…', '⏳ Создаю {0}…'],
    ['⏳ Generating…', '⏳ Yaratilmoqda…', '⏳ Создаю…'],
    ['⏳ Generating your file…', '⏳ Faylingiz yaratilmoqda…', '⏳ Создаю ваш файл…'],
    ['Saved {0} ({1} B)', '{0} saqlandi ({1} B)', 'Сохранено: {0} ({1} Б)'],
    ['Updated {0} ({1} B)', '{0} yangilandi ({1} B)', 'Обновлено: {0} ({1} Б)'],
    ['Deleted {0}', '{0} o‘chirildi', 'Удалено: {0}'],
    ['No files yet', 'Hali fayllar yo‘q', 'Файлов пока нет'],
    ['No reminders', 'Eslatma yo‘q', 'Напоминаний нет'],
    ['Load error', 'Yuklashda xato', 'Ошибка загрузки'],
    ['Not yet', 'Hali yo‘q', 'Пока нет'],
  ];

  /* sentences with inline markup (trusted, static) — used by elements carrying data-i18n-html="key" */
  const HTMLD = {
    pfHint: ['Inside a project SHERZ switches to <b>Work mode</b>: deep problem solving, code and architecture.', 'Loyiha ichida SHERZ <b>Ish rejimiga</b> o‘tadi: chuqur muammo yechish, kod va arxitektura.', 'Внутри проекта SHERZ переходит в <b>рабочий режим</b>: глубокое решение задач, код и архитектура.'],
    pkText: ['SHERZ now keeps <b>one</b> Work Space per person, with up to <b>two roles</b> inside it. Pick the one to keep. Nothing is deleted: the others are archived.', 'SHERZ endi har bir kishiga <b>bitta</b> ish maydonini beradi, uning ichida <b>ikkitagacha rol</b> bo‘ladi. Qoldiradiganini tanlang. Hech narsa o‘chirilmaydi: qolganlari arxivlanadi.', 'Теперь у каждого человека <b>одно</b> рабочее пространство, а внутри него — до <b>двух ролей</b>. Выберите, какое оставить. Ничего не удаляется: остальные уйдут в архив.'],
    spHint: ['Skills are procedures you teach this Space. SHERZ uses the ones that match your message. Levels come from your approvals, never from SHERZ’s own opinion.', 'Ko‘nikmalar — bu maydonga o‘rgatadigan tartib-qoidalaringiz. SHERZ xabaringizga mos keladiganlaridan foydalanadi. Darajalar sizning tasdiqlaringizdan keladi, SHERZ ning o‘z fikridan emas.', 'Навыки — это процедуры, которым вы обучаете это пространство. SHERZ применяет те, что подходят к сообщению. Уровни зависят от ваших одобрений, а не от мнения самого SHERZ.'],
  };
  const LANG_NAME = { uz: 'O‘zbek', en: 'English', ru: 'Русский' };

  /* ───────────── matching ───────────── */
  const norm = (s) => String(s).replace(/[‘’ʻʼ`´]/g, "'").replace(/…/g, '...').replace(/\s+/g, ' ').trim();
  const exact = new Map(), pats = [];
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const entry of D) {
    for (const s of entry) {
      const k = norm(s);
      if (/\{\d\}/.test(k)) {
        const re = new RegExp('^' + esc(k).replace(/\\\{\d\\\}/g, '(.+?)') + '$');
        pats.push({ re, entry });
      } else if (!exact.has(k)) exact.set(k, entry);
    }
  }
  const lookup = (core) => exact.get(core) || null;
  const fill = (tpl, caps, lang) => String(tpl).replace(/\{(\d)\}/g, (_, i) => { const c = caps[+i]; if (c == null) return ''; const e = lookup(norm(c)); return e ? e[IDX[lang]] : c; });

  function translate(str, lang) {
    const raw = String(str);
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(raw); if (!m || !m[2] || m[2].length > 400) return raw;
    const core = norm(m[2]); if (!/[\p{L}]/u.test(core)) return raw;
    const e = lookup(core);
    if (e) return m[1] + e[IDX[lang]] + m[3];
    for (const p of pats) {
      const x = p.re.exec(core);
      if (x) { const out = fill(p.entry[IDX[lang]], x.slice(1), lang); return m[1] + out + m[3]; }
    }
    return raw;
  }

  /* ───────────── language choice ───────────── */
  const safe = (fn, d) => { try { return fn(); } catch (e) { return d; } };
  const readPref = () => { const v = safe(() => localStorage.getItem(KEY), null); return v === 'uz' || v === 'en' || v === 'ru' ? v : 'auto'; };
  function detect() {
    const list = (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || '']);
    for (const l of list) { const c = String(l || '').toLowerCase().slice(0, 2); if (SUP.includes(c)) return c; }
    return 'en';
  }
  const S = { pref: readPref(), lang: 'en' };
  const resolve = () => (S.pref === 'auto' ? detect() : S.pref);
  S.lang = resolve();
  const listeners = [];

  /* ───────────── applying to the page ───────────── */
  const ATTRS = ['placeholder', 'title', 'aria-label', 'alt'];
  const UI_CARDS = '.space-intro,.project-intro,.plan-card,.gen-progress,.helper-card,.files-card,.agent-notice,.conv-empty';
  function skip(el, attrs) {
    if (!el || el.nodeType !== 1) return false;
    if (el.closest(attrs ? '[data-no-i18n]' : 'script,style,textarea,input,select,code,pre,[contenteditable="true"],[data-no-i18n],[data-i18n-html]')) return true;
    const log = el.closest('#log');
    return !!(log && !el.closest(UI_CARDS));                         // chat messages (yours and the AI's) are never translated
  }
  let applying = false;
  function doText(node) {
    const p = node.parentElement; if (!p || skip(p)) return;
    const t = translate(node.nodeValue, S.lang); if (t !== node.nodeValue) node.nodeValue = t;
  }
  function doAttrs(el) {
    if (skip(el, true)) return;
    for (const a of ATTRS) {
      if (!el.hasAttribute || !el.hasAttribute(a)) continue;
      const v = el.getAttribute(a), t = translate(v, S.lang); if (t !== v) el.setAttribute(a, t);
    }
  }
  function doHtml(el) {
    const k = el.getAttribute('data-i18n-html'), d = HTMLD[k]; if (!d) return;
    const h = d[IDX[S.lang]]; if (el.getAttribute('data-i18n-done') !== S.lang) { el.innerHTML = h; el.setAttribute('data-i18n-done', S.lang); }
  }
  function walk(root) {
    if (!root) return;
    if (root.nodeType === 3) return doText(root);
    if (root.nodeType !== 1) return;
    if (root.matches && root.matches('[data-i18n-html]')) return doHtml(root);
    doAttrs(root);
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.nodeType === 1 && n.matches('script,style,[data-no-i18n]') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    let n; const texts = [], els = [];
    while ((n = tw.nextNode())) (n.nodeType === 3 ? texts : els).push(n);
    els.forEach((e) => { if (e.hasAttribute('data-i18n-html')) doHtml(e); else doAttrs(e); });
    texts.forEach(doText);
  }
  function applyAll() {
    applying = true;
    try {
      document.documentElement.setAttribute('lang', S.lang);
      walk(document.body);
      syncSelector();
    } finally { applying = false; if (mo) mo.takeRecords(); }
  }
  let mo = null, queue = [], scheduled = false;
  function flush() {
    scheduled = false; const q = queue; queue = []; applying = true;
    try {
      for (const r of q) {
        if (r.type === 'childList') r.addedNodes.forEach((n) => { if (n.nodeType === 1 || n.nodeType === 3) walk(n); });
        else if (r.type === 'characterData') doText(r.target);
        else if (r.type === 'attributes') doAttrs(r.target);
      }
    } finally { applying = false; if (mo) mo.takeRecords(); }
  }
  function startObserver() {
    if (typeof MutationObserver !== 'function') return;
    mo = new MutationObserver((recs) => {
      if (applying) return;
      queue.push(...recs);
      if (!scheduled) { scheduled = true; (window.queueMicrotask || ((f) => Promise.resolve().then(f)))(flush); }
    });
    mo.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }

  /* ───────────── the language picker in the Appearance hub ───────────── */
  function syncSelector() {
    document.querySelectorAll('[data-lang-pref]').forEach((b) => {
      const on = b.getAttribute('data-lang-pref') === S.pref;
      b.setAttribute('aria-checked', on ? 'true' : 'false'); b.classList.toggle('on', on);
    });
  }
  function setLang(pref) {
    S.pref = pref === 'uz' || pref === 'en' || pref === 'ru' ? pref : 'auto';
    safe(() => (S.pref === 'auto' ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, S.pref)));
    const prev = S.lang; S.lang = resolve();
    document.querySelectorAll('[data-i18n-html]').forEach((e) => e.removeAttribute('data-i18n-done'));
    applyAll();
    if (prev !== S.lang) listeners.forEach((f) => safe(() => f(S.lang)));
    return S.lang;
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('[data-lang-pref]'); if (!b) return;
    e.preventDefault(); e.stopPropagation(); setLang(b.getAttribute('data-lang-pref'));
  });
  window.addEventListener('languagechange', () => { if (S.pref === 'auto') setLang('auto'); });

  window.SherzI18n = {
    get lang() { return S.lang; }, get pref() { return S.pref; }, supported: SUP.slice(), names: LANG_NAME,
    setLang, detect, translate: (s, l) => translate(s, l || S.lang), onChange: (f) => { if (typeof f === 'function') listeners.push(f); },
    t(key, vars) { const e = lookup(norm(key)); let out = e ? e[IDX[S.lang]] : String(key); if (vars) out = out.replace(/\{(\d)\}/g, (_, i) => (vars[+i] == null ? '' : String(vars[+i]))); return out; },
    _dict: D, _html: HTMLD,
  };

  function boot() { applyAll(); startObserver(); }
  if (document.body) boot(); else document.addEventListener('DOMContentLoaded', boot);
})();
