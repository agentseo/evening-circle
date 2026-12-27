# Evening Circle

**End the day with people, not a feed.**

A 20-minute circle before bed. Strangers light a lamp each, sit two minutes in silence, share good
moments from the day through one microphone, then put their phones face down and go to sleep.

**[Open the app](https://circle.agentseo.ru)** · [Watch the video](https://circle.agentseo.ru/media/about.mp4) ·
[Android app](https://circle.agentseo.ru/evening-circle.apk) · [Slides](docs/slides.pdf) · [The research behind it](docs/why.md)

The circle meets every day at 23:00 in Chiang Mai (UTC+7). To see it at any other time, open the site and press
"Try it now, 3 minutes". It needs no account.

[![A lamp on a desk at night, and a play button](docs/images/video.jpg)](https://circle.agentseo.ru/media/about.mp4)

![Five screens: a circle of lit lamps and the question "How are you now?"; breathing in the shared silence; holding the microphone; written moments; the farewell](docs/images/evening.jpg)

Built for the ETHChiangmai & Longevity Hackathon 2026, Longevity track.

## An evening

1. **Join.** Pick a name and agree to the rules: speak about yourself, don't interrupt, don't advise.
   Sign in with a six-digit code sent by email, or with Google in a browser. Reminders, an hour
   and five minutes before, come only if you turn them on: by email, and in the Android app by a notification. A short practice on your own needs no account.
   You can also make a circle yourself: a private one, which only people with your link can find, or
   one open to everyone. Open circles start at least half an hour apart, so people meet instead of scattering.
2. **Light your lamp.** Hold it for two seconds: "Your day is done."
3. **Silence.** Two minutes, breathing with the light.
4. **The circle.** One microphone lies in the middle. Whoever wants it takes it, for ten seconds or for
   five minutes. You can also write, or just listen.
5. **Good night.** "How are you now?" and "What did you notice?", then brush your teeth, phone face down. The lamp goes out.
6. **Morning.** Your diary already holds what you wrote in the evening. Add what stayed with you. Look back at
   your evenings as a list or in a calendar.

Nothing is strict. Come late, stay silent, leave when you are ready. If nobody else comes, a few quiet minutes with
yourself count too.

Your lamp grows with every whole circle you sit through. It never shrinks if you miss an evening, there are
no leaderboards, and speaking more earns nothing extra.

[Why these steps: the research behind them, and its limits](docs/why.md)

## The first evening

26 December 2026, 23:00. Three places were taken, and three lamps were lit, all on time. Two people pressed "Good night".
Two agreed to have their "before" and "after" counted, and one of them left calmer. Voices went both ways between a
computer and the Android app. Three lamps prove nothing yet, but the circle works.

## Strangers, safely

- Everyone signs in, so a person who was blocked can't come back under another name with the same email.
- A host can turn off a microphone or remove someone from the circle.
- Anyone can report a person. The owner of the circle reads every report and decides. Nobody else reads them yet,
  so the owner can't be reported in the app.
- Deleting an account doesn't lift a block.

## What happens to your words

| What | Where | How long |
|---|---|---|
| Voice | Passes through LiveKit | We don't record it |
| Written moments | Server memory | Until the circle ends. Your own stay in your diary |
| Your name in the circle | Server database | Up to about an hour after the circle. A report or a removal keeps the name with it |
| Your email and the name you last used | Server database. Only you and the owner of the circle see it | Until you delete your account |
| Circles, "I hear you", times you spoke | Server database: counts, not contents | Until you delete your account |
| Which account made a circle | Server database, never shown | An hour after the circle |
| Your diary | Your account, and the devices where you are signed in | Until you delete it. Without an account it stays on your device |
| "Before" and "after" answers | Your diary | If you agree, the circle adds them to a count when it ends |
| Whether and when to remind you | Server database. "On this phone" stays on the phone | Until you delete your account |
| Blocks, removals and reports | Server database | After you delete your account, a block stays, and so do removals and reports unless they were dismissed. They are kept without your email |

The diary keeps your own written words only, never anyone else's. It is not encrypted, so whoever runs the
server could read it.

## Run it

You need Node 24.

```sh
npm install
npm run build
npm start          # http://localhost:4300
```

Without settings nobody can sign in, and only a three-minute practice for one is open. Settings are
environment variables:

| Variable | Meaning |
|---|---|
| `CIRCLE_AT` | When the evening circle starts, with a time zone: `23:00+07:00` for every day, `2026-12-26T23:00:00+07:00` for one evening |
| `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | Turn on voice. All three, or none |
| `MAIL_HOST`, `MAIL_USER`, `MAIL_PASSWORD`, `OWNER_EMAIL` | Turn on sign-in: a mail server on port 465, the sender's address and password, and the address of the circle's owner. All four, or none |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Optional: "Continue with Google". The redirect address to register there is `PUBLIC_URL` + `/api/auth/callback/google` |
| `PUBLIC_URL` | The address people open, such as `https://circle.example.org` |
| `HOST`, `PORT`, `DATA_DIR` | Default to `127.0.0.1`, `4300` and `data` |

Phones allow the microphone only over HTTPS.

On a server with Docker, put the same variables in `.env` next to `docker-compose.yml` and run
`docker-compose up -d --build`. The app listens on `127.0.0.1:4300`; a web server in front must add HTTPS
and pass on `Host`, `X-Forwarded-For`, `X-Forwarded-Proto` and WebSocket upgrades.

## How it works

One Node process serves the page, the API and the room; React draws the page. The hard part is
keeping one shared microphone honest on unreliable phones:

- The first tap wins. The microphone is shown as free only after LiveKit confirms that nobody can speak.
- It comes back by itself after 30 seconds of silence, a lost connection or a closed page. If a browser
  can't measure silence, it asks every five minutes instead.
- A restart in the middle of a circle keeps the lamps and the timing, and takes back every right to speak.
- The farewell waits for the last speaker, up to 30 minutes from the start.

## Tests

```sh
npx playwright install chromium
npm test             # rules, room, microphone, accounts, diary
npm run test:e2e     # three browsers go through a whole practice circle
npm run test:own     # private circles by a link, open ones that never share a time
npm run test:alone   # an evening with nobody else in it
npm run test:app     # the first page for guests and members, reminders
npm run test:diary   # the diary as a list and a calendar
npm run test:google  # signing in with Google from the Android app
LIVEKIT_SERVER=/path/to/livekit-server npm run test:host    # a host removes the person who is speaking
LIVEKIT_SERVER=/path/to/livekit-server npm run test:voice   # two people pass the microphone
```

**Status:** these tests pass in desktop Chromium. We have used the circle with voice on a computer and in the Android app.
A real iPhone is not tested yet.

## The video

[docs/evening-circle.mp4](docs/evening-circle.mp4). The app in it is real, with test accounts and voices. The four shots
before it, from the sleep chart to the lamp, are generated, and so is the narrator's voice.

## License

[MIT](LICENSE)
