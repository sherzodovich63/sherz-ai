SHERZ — apply the server.js edits automatically (account safety + reminders + live stream)

WHY: your server log shows 404 for /api/account/security and /api/stream/ticket, and the chat still
answers "Eslatma tayyor (lokal)". That means the running server.js does not contain these edits yet.
This patcher puts them in for you, safely.

BEFORE (once):
  1. Files from sherz-reminders-sse.zip are copied into the project
     (lib/reminders.js, lib/reminderParse.js, lib/sseTicket.js, routes/stream.js, public/index.html).
  2. In prisma/schema.prisma, inside "model Reminder", replace these three lines
         status       String    @default("pending") // pending | fired | cancelled
         createdAt    DateTime  @default(now())
         firedAt      DateTime?
     with
         status       String    @default("pending") // pending | fired | cancelled | done
         kind         String    @default("reminder") // reminder | todo | habit
         notes        String?
         rrule        String?
         createdAt    DateTime  @default(now())
         firedAt      DateTime?
     and under "@@index([userId, status])" add the line
         @@index([status, scheduledFor])

RUN (in your project folder, where server.js is):
  1. Copy apply-server-patch.mjs and patch_edits.json next to server.js.
  2. node apply-server-patch.mjs
        - makes a backup  server.js.bak-<date>
        - prints "applied" / "already in" for each of the 17 edits
        - if ANY piece does not match your file it stops and changes NOTHING
        - refuses to write a file that fails the syntax check
  3. npx prisma db push
     npx prisma generate
  4. Stop the server (Ctrl+C) and start it again (npm start).

CHECK (10 seconds):
  Open  http://localhost:3000/api/account/security  in the browser.
    - 401 / "Authorization header" message  → the route exists. 
    - 404                                   → the server running is still the old one (restart it,
                                              and make sure you stopped the old window).
  Then tell SHERZ:  remind me after 2 minutes drinking water
  You should get "Done — I'll remind you at HH:MM: Drinking water", and a ⏰ message about a minute
  after that time.

Running it twice is harmless ("already in").
