# Mixed-language adaptation (code-switching)
SHERZ reads the person's own recent messages (lib/codeSwitch.js, no model call, nothing stored) and finds the English/Russian words they keep using inside Uzbek sentences ("meeting", "deadline", "ladno").
brain/replyGuards.js adds a LANGUAGE STYLE block to the prompt: mirror only THEIR words, keep Uzbek endings, keep their script, never add new slang, never comment on it.
People who write clean get the opposite rule: clean language, no sprinkled foreign words. Under 3 judged messages nothing is added.
Applies to text chat, spoken turns (pipeline) and expert mode. Tune: EN_LOAN / RU_TRANSLIT lists in lib/codeSwitch.js.
